# Arbio Router — technical documentation

_The short overview is in the [README](../README.md). This page has the full details: architecture, prompts, rules, learning, test runs, maintenance and scaling._

Big Berlin Hack 2026, Arbio track. Each Arbio team is a node that solves its part of a guest problem automatically. Work is handed from node to node, and a person is involved only for an explicit, listed reason — and the network learns from every case a person resolves.

There are no installs: it runs on plain Node 20 with **zero dependencies** (`package.json` and its lock file list none). The data is read from `../arbio-bbh-2026/data`, or from `DATA_DIR` if set. How that raw data becomes the knowledge graph and facts: **[DATA_PROCESSING.md](../DATA_PROCESSING.md)**.

**Built with four technology partners:** [Tavily](#tavily-web-search-for-the-outside-world) (web search), [Google Gemini](#google-gemini-reading-guest-photos) (photo reading), [Gradium](#gradium-voice-messages-and-read-aloud) (voice) and [Aikido](#aikido-security-scan) (security scan) — see [Technology partners](#technology-partners).

### Run the UI

```bash
npm start                  # same as: node server.mjs → http://localhost:3000 (add --offline to force the fallback)
```

**Step-by-step test guide, guests to use and supported questions: [TESTING.md](../TESTING.md).**

The app starts **empty** at the data snapshot (Sat 28 Nov 2026, 10:00, Berlin) and the clock runs in real time. Cases appear only from messages guests send; nothing is pre-loaded. State lives in memory until the server restarts; lessons the network learned are kept in `learned/learned.json`.

The guest and the team each have their own address and session, so both can be open side by side in one browser:

| Address | Who | What they see |
|---|---|---|
| `/` | Anyone | Sign-in page with a Guest / Arbio team switch |
| `/guest` | **Guest** | Booking number + last name, or a demo guest button (signs in with a fresh chat and sends that guest's real question from the data). Only their own stay: a chat in their language, with **photo upload** (Gemini) and **voice messages** (Gradium), plus the plain status of their requests |
| `/team` | **Arbio team** | Any email and password (demo), plus "My team". Five tabs below |

Team tabs (each at its own address, e.g. `/team/cases/INC-0006`):
- **Console** (`/team`): live team-node graph, metrics and a live feed of what happened and why. Picking a team in the top bar narrows the graph, metrics and feed to that team's own work; **All teams** (supervisor) sees everything.
- **Cases**: per case a one-line summary, a 4-step story (guest wrote → understood → routed → outcome), the conversation (with guest photos and what Gemini saw), what each team did, why a person is needed, and the rules that decided it. The full timeline and the facts checked open on demand.
- **Human queue**: only the tasks that need a person, each with the reason and a brief, filterable by urgency and kind of case. Resolve with a reply, a handoff or "done outside the system"; "Do this automatically next time" (on by default) teaches the network from that **single** resolution.
- **Guest chat**: write as any demo guest through the live pipeline.
- **Learned**: answers, skills and rules the network learned; approve or reject the risky ones.

The server holds one engine, network and learner in memory and pushes every change to the browser (SSE). No build step: `server.mjs` plus plain HTML, CSS and JS in `ui/`.

**How the chat understands follow-ups:** the classifier, the support answer and the reply writer all see the last 6 messages of the chat, so short follow-ups ("and the wifi?", "still not working") are read in context.

### Scripts

```bash
node scripts/check-world.mjs                  # data loads, joins and inheritance resolve
node scripts/check-config.mjs                 # every rule's ticket has a skill on its node; edges/templates valid
node scripts/replay-hero.mjs --quiet --live   # replay the whole day (14 situations) through the live LLM: node stats, human queue, hero checks
node scripts/replay-hero.mjs --only=S04,S02   # full decision log for chosen situations (add --live for the LLM)
node scripts/test-scenarios.mjs               # 8 NEW conversations through the live LLM (Bedrock)
node scripts/test-learning.mjs                # people resolve tickets → network learns answers, skills, rules
node scripts/inspect-state.mjs nodes.pm metrics views.guests   # read any state variable after the replay
```

The `.env` file is git-ignored (see `.env.example`). It holds:

| Variable | For |
|---|---|
| `BEDROCK_LLM_MODEL_ID`, `AWS_BEARER_TOKEN_BEDROCK`, `Runtime_endpoint` | The main LLM: Qwen3-235B on AWS Bedrock, eu-central-1 |
| `TAVILY_KEY` | Tavily web search |
| `GEMINI_KEY` (`GEMINI_PROJECT_NAME`, optional `GEMINI_MODEL`, default `gemini-flash-latest`) | Google Gemini photo reading |
| `GRADIUM_KEY` (optional `GRADIUM_URL`, default the EU endpoint) | Gradium speech-to-text and text-to-speech |

Every partner is optional: without its key the feature is switched off and the rest works unchanged. `TAVILY_OFF=1`, `GEMINI_OFF=1` or `GRADIUM_OFF=1` switch one off on purpose.

We test and report the **live** mode. The offline path (keywords + playbooks) stays in the code only as a safety net: if Bedrock times out or the token expires during a demo, the system degrades instead of stopping. `LLM_OFF=1` or `--no-llm` forces it.

---

## 1. What we built

**Latest live results** (Qwen3-235B on Bedrock; full details in [Test results](#test-results-live)):

| Run | Result |
|---|---|
| Replay of all 14 situations | **85%** of node tasks automatic (76 of 89); 13 go to a person, each with a stated reason; **11/11 hero checks pass** |
| 8 new conversations (not in the data pack) | **88%** automatic (23 of 26); a message with three problems was split into three cases; replies in the guest's language (ES, IT, DE) |
| Learning loop | Learned answer reused for the 3rd guest; a skill taught once removed the next escalation; a risky lesson stayed proposed until approved |

**What gets caught from the data alone.** No situation is hardcoded anywhere:
- **Building, not flat:** the heating-maintenance email is linked to the front building. The cold shower becomes a building incident, no technician is sent, and a guest arriving tonight in the same building is warned (S04, S02).
- **Before the guest notices:**
  - the 9% lock battery before a night arrival
  - the auto-reply wrongly saying the washing machine works
  - a door-code change
  - a double booking that isn't written anywhere
- **Repeat failure:** the boiler fails again and the repair quote is above the owner's limit, so written owner consent is required.
- **Outdated knowledge:** a knowledge entry that a later repair record contradicts is flagged.

---

## Technology partners

All partner calls are plain HTTPS from `core/partners.mjs` (no SDKs, still zero dependencies). Keys stay in `.env` and never reach the browser.

```
guest ──text──────────────────────────────┐
guest ──voice──► Gradium speech-to-text ──┤
guest ──photo──► Gemini reads it ─────────┼──► classifier ► rulebook ► team nodes ► reply ──► guest
                                          │                    │                      │
                                          │      Guest Communication: our data has     └─► Gradium read-aloud (on request)
                                          │      nothing about a public place?
                                          │      ──► Tavily web search ──► answer with named places
```

### Tavily: web search for the outside world

**Problem:** "Is there a pharmacy nearby that's open on Saturday?" or "Any good Italian restaurant close by?" — nothing in Arbio's data answers it, so before, it went to a person.

**What happens now** (`core/support.mjs`, `SUPPORT_ANSWER` prompt):
1. The support step first answers from the flat's own data, as always. It now also knows the flat's neighbourhood and address.
2. If the question is about a **public place or service outside the flat** and our data has nothing specific, the model writes a search query with the area (e.g. *"Italian restaurant near Am Kanalbogen 7, Neukölln, Berlin"*).
3. **Tavily** searches the web; the results go back to the model as sources of kind `web`.
4. The guest gets named places, told it comes from a web search and that opening hours are best checked. The task log keeps the query and the source URLs.

**Guard rails:** web search is never used for anything about the flat, the booking, money, access codes or rules — those still come only from our data, or go to a person.

**Tested live:** "pharmacy open on Saturday" and "Italian restaurant close by" (Kanalblick, Neukölln) were answered with named places from the web; "wifi password" and an Italian "supermarket open on Sunday" question were still answered from our own data, without a web search.

### Google Gemini: reading guest photos

**Problem:** guests send photos — mould, a leak, an error display, damage — and a photo says more than their text.

**What happens now** (`core/photos.mjs`, `PHOTO_READER` prompt):
1. The guest taps the photo button; the browser shrinks the photo (max 1280 px, JPEG) and sends it with the message.
2. **Gemini** (`gemini-flash-latest`, structured JSON output) describes what is visible and returns: a description, any **error code or display text**, the **kind** (mould, water leak, damage, dirt, pest, appliance error, heating, lock/door, missing item, safety…), the **severity** (none / minor / serious / urgent) and whether it is a **health or safety risk**.
3. That reading is added to the guest's message, so the classifier, the rules and the reply all work from it: a mould photo counts as mould even if the text only says "look at this".
4. In **Cases**, the photo appears in the conversation with a "Gemini saw: …" box and chips for kind, severity and health risk.

**Guard rails:** Gemini describes only what it can see — no guessing causes or blaming anyone. Only jpeg, png, webp and heic up to 6 MB are read; uploads over 12 MB are refused by the server.

### Gradium: voice messages and read-aloud

**Problem:** a guest locked out at midnight, with bags and a child, shouldn't have to type.

**What happens now** (`core/partners.mjs`, `ui/views/chatbox.js`):
1. **Voice message:** the guest taps the microphone, speaks, and taps again. The browser records 16-bit mono WAV; **Gradium speech-to-text** (`/speech/asr`) turns it into text, which is sent through the normal pipeline like a typed message.
2. **Read aloud:** each Arbio reply has a speaker button. **Gradium text-to-speech** (`/speech/tts`) reads it with a voice matching the reply's language: English, German, French, Spanish or Portuguese (other languages use the English voice). Replies are never read aloud automatically.

**Tested live:** a German and a French sentence went text → Gradium speech → Gradium transcription and came back word for word.

### Aikido: security scan

The GitHub repository is connected to **Aikido**, which scans the code, the dependencies and the settings on every push. To give it a full view of the packages we added `package.json` and `package-lock.json`: they list **no dependencies at all**, so there are no third-party libraries that could carry known vulnerabilities.

![Aikido scan of arbio_router](aikido-scan.webp)

**Result of the scan on `main`: 1 issue, severity Medium, no high or critical issues.**

| Finding | Where | What it means for us |
|---|---|---|
| "Using document write methods can lead to XSS attacks" | `ui/views/cases.js`, `ui/views/console.js` | The UI builds HTML with `innerHTML`. Every value that comes from a guest, the data or the model passes through `esc()` (`ui/lib.js`) first, which escapes `& < > " '`, so guest text is shown as text, never run as code. The finding is about the pattern; the next step is to build those two views with DOM methods (`textContent`) so the pattern is gone entirely. |

Other security measures in the app: secrets only in the git-ignored `.env` (never sent to the browser); session cookies are `HttpOnly` and `SameSite=Lax`; request bodies are capped at 12 MB; server errors return a generic message instead of internal details; partner calls have timeouts. The sign-in itself is a demo without real passwords (see Known limits in TESTING.md).

---

## 2. Architecture

### 2.0 System overview

```mermaid
flowchart TB
    subgraph IN["Signals"]
        G["Guest messages<br/>Airbnb · Booking · WhatsApp · email"]
        E["Ops emails<br/>building mgmt · owners · technicians"]
        D["Device events<br/>smart locks · batteries"]
        C["Clock<br/>snapshot time + real time"]
    end

    subgraph UND["1 · Understand"]
        CL["LLM classifier<br/>case type · cues · split multi-problem messages"]
        KW["Keyword fallback<br/>if Bedrock is unavailable"]
    end

    subgraph KNOW["2 · Know"]
        W["World loader<br/>units ← building ← property ← city<br/>bookings · locks · jobs · people"]
        F["Facts<br/>from emails and knowledge<br/>+ derived: broken amenities, weak batteries,<br/>double bookings, repeat repairs, contradictions"]
        DIR["Directory<br/>technicians · owners · building mgmt<br/>on-call · limits · spares"]
    end

    subgraph DEC["3 · Decide"]
        R["Rulebook as data<br/>rules.json + learned rules"]
        EN["Engine<br/>incidents · tickets · scope promotion<br/>proactive scan · because trace"]
    end

    subgraph NET["4 · Act: team-node network"]
        OR["Orchestrator<br/>routes each ticket to its team node"]
        GC["Guest Communication"]
        PM["Property Management"]
        GE["Guest Experience"]
        CO["Central Ops"]
        FO["FinOps"]
        CP["Cleaning partner"]
        EXT["External nodes<br/>technician · building mgmt · owner"]
    end

    subgraph OUT["Outcomes"]
        A["auto<br/>done by the node"]
        H["handoff<br/>sub-ticket to a neighbour node"]
        WT["wait<br/>until the external party replies<br/>or the deadline passes"]
        HU["human<br/>only for a listed reason<br/>with a 30-second brief"]
    end

    REPLY["Guest reply<br/>LLM in guest language<br/>+ promise guard, template fallback"]
    LEARN["Learning loop<br/>human resolutions → learned answers,<br/>skills and rules"]
    STORE[("Shared state store<br/>clock · facts · signals · incidents · tickets<br/>history · bus · nodes.* · views · metrics · learning")]

    IN --> UND
    CL -. "on error" .-> KW
    UND --> EN
    W --> F
    F --> EN
    R --> EN
    EN --> OR
    OR --> GC & PM & GE & CO & FO & CP
    PM --> EXT
    GC & PM & GE & CO & FO & CP & EXT --> OUT
    H --> OR
    A --> REPLY
    HU -->|"person resolves"| LEARN
    LEARN -->|"learned rules"| R
    LEARN -->|"learned skills and answers"| NET
    DIR -.-> NET
    EN <--> STORE
    NET <--> STORE
    LEARN <--> STORE
```

### 2.0.1 How the team nodes connect

Edges come from `nodes.json`. A node can only hand work to a node it has an edge to.

```mermaid
flowchart LR
    GC["Guest Communication<br/>front door, owns the guest"]
    PM["Property Management<br/>physical work, owners"]
    GE["Guest Experience<br/>compensation · reviews"]
    CO["Central Ops<br/>calendar · moves"]
    FO["FinOps<br/>refunds · payment links"]
    CP["Cleaning partner"]
    T["Technician"]
    BM["Building management"]
    OW["Owner"]

    GC --> PM & GE & CO & CP & FO
    PM --> T & BM & OW & CP & GC
    GE --> FO & GC
    CO --> CP & GC & FO
    FO --> GE
    CP --> PM & CO & FO
    T --> PM
    BM --> PM
    OW --> PM
```

### 2.0.2 One message, end to end

This is the "boiler fails again, toddler is freezing" thread from the live test.

```mermaid
sequenceDiagram
    autonumber
    actor Guest
    participant U as Understand (LLM)
    participant EN as Engine + rulebook
    participant GC as Guest Comm node
    participant PM as Property Mgmt node
    participant OW as Owner node
    participant GE as Guest Experience node
    participant FO as FinOps node
    participant P as Person (on call)

    Guest->>U: "Boiler shows F.28 again, 15 °C, toddler freezing"
    U->>EN: heating_hot_water · cues: child, health, failedFix
    EN->>EN: own boiler + child + repeat facts + quote over owner limit<br/>→ URGENT, flags repeat_issue and owner_consent_required
    EN->>GC: keep_guest_warm
    GC-->>Guest: "Working on a technician, use the heater in the hallway cupboard" (LLM-written, promise-checked)
    EN->>PM: book_technician (heating)
    PM->>P: phone_call_external — technician by city and specialty, owner limit, quote (brief)
    EN->>PM: owner_consent
    PM->>OW: written consent request → wait (chase after 24 h)
    Note over EN: Later: technician note "part arrives Monday, no safe fix"
    EN->>GE: compensation (fix failed)
    GE->>FO: within limit → execute_refund
    FO-->>Guest: refund confirmation
    Guest->>U: "It works again now"
    U->>EN: resolved
    EN->>EN: cancel the technician and move tasks → confirm_close
```

### 2.0.3 Ticket lifecycle

```mermaid
stateDiagram-v2
    [*] --> open: rule creates the ticket
    open --> done: node skill succeeds (auto)
    open --> done: handoff, and a sub-ticket opens on a neighbour node
    open --> waiting_external: request sent to technician / building mgmt / owner
    open --> needs_human: listed reason (with brief)
    open --> blocked: waits for another ticket
    blocked --> open: blocker done
    waiting_external --> done: reply signal arrives
    waiting_external --> needs_human: deadline passed (external_no_response)
    needs_human --> done: person resolves it → the learning loop records it
    open --> cancelled: guest confirms fixed / rule cancels
    needs_human --> cancelled: no longer needed
    done --> [*]
    cancelled --> [*]
```

**Principle:** the LLM reads language, and the rulebook plus the node skills decide. Every decision and every ticket change is logged with a human-readable reason.

### 2.1 Shared state (`core/state.mjs`)

There is one state tree. The engine, the nodes, the clock, the scripts and the UI all read and write it.

| Path | What it holds |
|---|---|
| `clock.now`, `clock.snapshotAt` | Replay/live time |
| `facts[]` | Everything known per flat, building or property, with source, tags, validity and confidence |
| `signals[]` | Every input, with how it was classified (`by: llm \| keywords \| event`) |
| `incidents[]` | The problem: case type, scope (reservation/unit/building), priority, status, cues, flags, offers, decision trace, guest messages, `fixConfirmed`, `guestInformed` |
| `tickets[]` | The work per team: key, team, status (`open \| blocked \| waiting_external \| needs_human \| done \| cancelled`), priority, due time, resolution (auto/human), actions, human brief |
| `history[]` | Every change with its reason, cause signal and rule id |
| `bus[]` | Node-to-node handoff messages |
| `nodes.<id>` | Per-node state variables: `status`, `inbox[]`, `waiting[]`, `humanQueue[]`, `counters{auto, handoff, human, waiting}`, `lastAction`, `skills[]`, `edges[]`, `limits` |
| `views.guests / units / buildings` | Derived per guest, flat and building: open and closed incidents, messages, flags |
| `metrics` | Automation rate, human queue per node, open work by priority and by node, handoffs |
| `learning.resolutions / answers / skills / rules` | Everything people taught the network, with status (active/proposed), scope, examples and uses |

The store's API:
- **Read:** `store.get('nodes.pm.humanQueue')`, `store.select(fn)`
- **Watch:** `store.subscribe('nodes.', fn)`
- **Write:** `store.set / patch / push(path, value, reason)`
- **Export:** `store.snapshot()` returns JSON for an API or UI

### 2.2 Nodes and skills (`core/node.mjs`, `core/roles/*`, `core/nodes.json`)

Each node has three parts:
- **Config** in `nodes.json`: name, role, edges, limits, hours.
- **Skill module** in `core/roles/`.
- **State** in `nodes.<id>`.

A skill returns exactly one outcome:
- **auto:** done by the node itself.
- **handoff:** done, plus sub-tickets for neighbour nodes. Only along edges in `nodes.json`; any other handoff throws an error.
- **wait:** a request was sent to an external party. A later signal from them completes the ticket. After `externalWaitMinutes`, the deadline watcher hands it to a person.
- **human:** a person is needed, for one of the reasons in `nodes.json → humanRequired`: physical presence, phone-only contact, owner relationship, money over a limit, safety, no option found, rule-change approval, public statement, or no external response. The ticket comes with a 30-second brief.

| Node | Skills |
|---|---|
| **Guest Communication** | answer_guest (grounded support plus status updates), send_message, inform_building_guests, warn_arrival, keep_guest_warm, send_backup_plan, remote_open_or_backup, correct_guest, pet_decline, warn_guest_house_rules, check_cleaning_plan (late check-out / early check-in), extension_check, request_photos, find_replacement_flat, tell_moved_guest, update_guide_code, tell_inhouse_new_code, fix_knowledge, parking_help, update_guest_30min, confirm_close |
| **Property Management** | book_technician (by specialty, from people data), contact_building_mgmt, owner_consent, tell_owner, site_inspection, replace_lock_battery, replace_safety_device, compile_evidence, statement_building_mgmt, wifi_repair, buy_item, verify_repair |
| **Guest Experience** | compensation (severity × duration, within limit, else senior + Finance), review_response |
| **Central Ops** | relocate_booking, hold_and_move, extend_booking, block_calendar, reschedule_cleaning |
| **FinOps** | execute_refund (and tells the guest), send_payment_link, deposit_claim |
| **Cleaning partner** | cleaner_return, bring_item (finds items in the flat or elsewhere in the building), backup_key_return, damage_check, move_cleaning |
| **Technician / Building mgmt / Owner** | technician_visit, building_mgmt_request, owner_request (send a request, then wait) |

**Nothing about a specific situation is hardcoded in skills.** Contacts, technicians by city and specialty, on-call people, owner spend limits and spare parts all come from `core/directory.mjs`, which reads people data, property contacts and facts. If data is missing (no technician, no owner contact), the skill escalates with `no_option_found` and says what to add.

### 2.3 Rules (`core/rules.json`)

Rules are data: `case` + `when` (conditions over `unit.*`, `guest.*`, `cues.*`, `facts`, `time.*`) → `then` (scope, priority, tickets with parameters, offers, flags, cancellations, guest-message template).

- Every rule that matches is applied: priority takes the highest value, and tickets and offers accumulate.
- Every rule has a `because`, which shows up in the decision trace.
- Operators: equals, `in`, `gte`, `lte`, `has` (for fact tags), `not`, `exists`, `any`, `all`.

### 2.4 LLM layer (`core/prompts.mjs`, `core/llm.mjs`, `core/understand.mjs`, `core/support.mjs`)

| Prompt | Job | Guard rails |
|---|---|---|
| `CLASSIFIER` | Labels the case type and cues, and splits multi-problem messages | General definitions for every case and cue. It labels only; the rules decide |
| `FACT_EXTRACTOR` | Turns emails and knowledge into linked facts | Only place ids from the catalogue; evidence quoted; noise ignored |
| `SUPPORT_ANSWER` | Answers guest questions from the flat's own data, with source ids; asks for a **web search** (Tavily) when the question is about a public place outside the flat | Trust order for conflicting sources (newest repair record wins); internal notes never repeated; web results only for public places, never for the flat, money, codes or rules |
| `GUEST_REPLY` | Turns the decision into a message in the guest's language | DONE / IN PROGRESS / MAY OFFER / TEMPLATE lists. **`checkPromises` rejects any time, amount or "final" claim not in the approved material and falls back to the template** |
| `ANSWER_MATCH` | Decides whether a new guest question means the same as one a person answered before (any wording or language) | Only reuses a learned answer when it is truly the same question |
| `PHOTO_READER` (Gemini) | Describes a guest photo: kind of problem, severity, health risk, display text | Describes only what is visible; never guesses causes |
| `nodeAgentPrompt(node)` | System prompt for a node agent | Built from `nodes.json` (role, edges, limits, skills, human reasons), so it never drifts out of date |

**Prompt rule: prompts describe behaviour, never scenarios.**
- No guest names, flats, codes, times or example messages from the data pack go into a prompt.
- If the system fails on a case, fix the general instruction, the rule, the skill or the data — never add the case's wording to a prompt.
- `scripts/test-scenarios.mjs` uses new messages that aren't in the data pack, to check that the system generalises.

### 2.5 Learning loop (`core/learning.mjs`): the network learns from people

Whenever a person resolves a `needs_human` ticket, they say what they did:

```js
await network.completeByHuman(ticketId, {
  note: 'Cleaner has spare batteries and is in the building today',
  teach: true,                                   // "do this automatically next time"
  actions: [
    { type: 'message', text: 'Hi Henrik, the closest gym is …' },          // reply to the guest
    { type: 'handoff', node: 'cleaning', key: 'partner_job', title: '…' }, // work for another node
    { type: 'job', text: '…' },                                            // something done outside the system
    { type: 'set_priority', priority: 'high' },
  ],
});
```

The actions are carried out. The resolution is then recorded in the shared state (`learning.resolutions`) and in `learned/learned.json`, and generalised:
- Values from the case become template variables: guest name, flat, property, city, wifi name and password, dates.
- If a code is left in the text, the lesson only holds for that flat. Otherwise it holds for the property, or the city when the examples come from different properties.
- Conditions are the cues and fact tags that all examples share.
- With the LLM on, the `LEARNER` prompt adds intent keywords (so differently worded questions match) and checks whether the resolution is reusable.

A **single** resolution is enough (`learning.minExamples` is 1 in `nodes.json`, and "Do this automatically next time" is ticked by default in the Human queue). The network then creates one of three kinds of lesson:

| Lesson | What it is | Used where |
|---|---|---|
| **Learned answer** (`L-ANS-…`) | A guest question no data source could answer, plus the person's reply as a template | `answer_guest` checks learned answers before escalating — by shared keywords first, then by meaning with the `ANSWER_MATCH` prompt, so a question in other words or another language still matches — and the next guest in scope gets it automatically |
| **Learned skill** (`L-SKL-…`) | A node escalated a ticket type; the person's steps (message, handoff, job) | `Node.handle`: if the node would go to a person and a learned skill matches, the node runs those steps instead |
| **Learned rule** (`L-RULE-…`) | People keep adding the same follow-up work to a kind of case | Added to the engine's rulebook, so the work is created up front. It shows up as a fired rule with a "Learned from N human resolution(s)" reason |

**Safety:**
- Messages, handoffs, jobs and priority changes activate automatically.
- A lesson stays **proposed** until a person approves it (`learner.approve(id)`) if it involves FinOps or the owner, or comes from a money, owner, safety or public-statement escalation.
- `check-config` also checks learned rules and skills: the skills must exist and the edges must be allowed.

Demo: `node scripts/test-learning.mjs`:
- **A.** Two people answer a "gym nearby?" question. The third guest at the same property gets the answer automatically; a guest in Vienna does not.
- **B.** A person teaches once that the cleaner swaps lock batteries. The next battery alert is handled with no person, through the learned skill and the learned rule.
- **C.** A lesson about a public statement stays proposed until approved.

---

## Test results (live)

Run on **28 Nov 2026** against Qwen3-235B (`qwen.qwen3-235b-a22b-2507-v1:0`) on Bedrock, eu-central-1. To reproduce: `node scripts/check-world.mjs && node scripts/check-config.mjs && node scripts/replay-hero.mjs --quiet --live && node scripts/test-scenarios.mjs && node scripts/test-learning.mjs`.

### Summary

| Suite | What it tests | Result |
|---|---|---|
| `check-world` | Counts match `_meta.json`; every reservation, conversation, access code and situation reference resolves; inheritance (check-in steps 1–4, heating type, shared building) | ✅ **28 / 28 checks** |
| `check-config` | Every rule's ticket has a skill on its node; edges and templates exist; learned items are valid | ✅ **0 problems**: 9 nodes, 52 skills, 37 rules, 12 templates |
| `replay-hero --live` | The whole day: snapshot bootstrap + all 73 timed events of the 14 situations, through the live LLM | ✅ **11 / 11 hero checks**, 85% automatic, 145 s, 64 live classifications |
| `test-scenarios` (live) | 8 new conversations, not from the data pack, including multi-step threads | ✅ **88% automatic** (23 auto / 3 human), all 8 behave as expected |
| `test-learning` (live) | Learned answers, skills and rules from human resolutions; scope; approval of risky lessons | ✅ all 3 learning modes work; scope respected; risky lesson proposed → approved |

### Full replay of the 14 situations (live)

| Metric | Value |
|---|---|
| Incidents opened | 37 (19 fully closed by the end of the replay: fix confirmed + guest told) |
| Tickets (node tasks) | 89: **76 automatic (85%)**, 13 to a person |
| Node-to-node handoffs | 23 |
| Proactive alerts | Outdated wifi knowledge (router replaced), wrong washing-machine promise by the auto-reply |

| Node | Automatic | To a person |
|---|---|---|
| Guest Communication | 35 | 4 |
| Property Management | 5 | 7 |
| Guest Experience | 7 | 1 |
| Central Ops | 3 | 0 |
| FinOps | 12 | 0 |
| Cleaning partner | 12 | 0 |

**Why a person was needed (13):**

| Reason | Count |
|---|---|
| Someone has to go to the flat | 4 |
| No free flat or option found | 3 |
| Phone call to an outside party | 2 |
| Public statement | 2 |
| Outside party didn't reply in time | 1 |
| Knowledge edit needs approval | 1 |

There are **0** escalations for a missing skill or a failed skill.

**Hero checks (11/11 pass):**

| Situation | Check |
|---|---|
| S04 cold shower | Becomes a building incident |
| S04 + S02 | Daniel (Studio 11, arrives tonight) is part of the same building incident |
| S04 | No technician sent (the building's heating, not Arbio's) |
| S01 boiler | Urgent (child + cold) |
| S01 | Repeat issue + owner consent required (quote 4,380 EUR > 300 EUR limit) |
| S01 | Move offered |
| S09 wifi | Outdated knowledge flagged |
| S09 | Case confirmed fixed when the guest says "It is back" |
| S05 | Wrong washing-machine promise caught and correction drafted before the 15:00 arrival |
| S08 | Double booking in Kanalblick 1.2 detected (not mentioned anywhere in the docs) |
| S08 / S05 | Door-code change pushed to check-in guides and guests staying across the change |

### New conversations (live)

| # | Scenario | Understood as | Outcome |
|---|---|---|---|
| 1 | Wifi password question; old network name doesn't work | wifi | Answer with the **current** network from the newest repair record; outdated knowledge flagged → knowledge edit for approval |
| 2 | One message: towels missing, washing machine broken, garage remote | cleaning + amenity + parking (**split into 3 cases**) | Re-clean dispatched, wrong promise corrected, garage instructions; one combined reply in **Spanish** |
| 3 | Thread: boiler fails → technician "part on Monday" → "move or money back" → "works again" | heating, with child / health / failedFix → wantsRefund → resolved | Urgent; technician call (person); owner consent sent and waited on; compensation **only after** the fix failed; refund paid; repair and move tasks **cancelled** when fixed |
| 4 | Night lock-out, keypad blinks red | access (night) | Backup key box sent automatically; key-return check added to the next cleaning |
| 5 | Italian family: cot + high chair | item request (+ parking) | Cot from storage in the building, high chair ordered by PM; reply in **Italian** matches the plan |
| 6 | Dog in a no-pets building | pet request | Declined with free cancellation offered |
| 7 | Cold shower in the front building | heating | Building incident from the maintenance email, no technician; building management asked by email and waited on |
| 8 | Past guest wants compensation, threatens a review | compensation | Amount computed from rules (not from the threat), paid by FinOps, guest told |

**LLM quality signals:**

| Signal | Value |
|---|---|
| Classifier latency | avg **1.7 s**, max 2.4 s per message |
| Replies written by the LLM | 5, plus 3 support answers grounded in the flat's data |
| Replies blocked by the promise guard | **1**: the LLM added dates ("30.11", "01.12") that were not in the decision, so the approved template was sent instead |

### Learning loop (live)

| Step | Result |
|---|---|
| A · Two different guests ask about a gym and people answer | 1st: "seen 1/2"; 2nd: **learned answer `L-ANS` [active]**, scoped to the property |
| A · A 3rd guest at the same property asks, worded differently | **Answered automatically** with the learned answer and their own name |
| A · A guest in Vienna asks the same | Not answered with the Berlin answer (scope respected) → person |
| B · A person teaches once: "the cleaner swaps lock batteries" | **Learned skill `L-SKL` + learned rule `L-RULE` [active]** |
| B · The next battery alert, another flat | Rule `L-RULE` fires; PM runs the learned skill instead of escalating; cleaning job auto-created → **0 people** |
| C · A person teaches a public-statement resolution | Learned skill stays **proposed**; active only after `approve()` |

### Known limitations seen in testing

- The external-wait deadlines are placeholders, so in the long replay one owner request escalated to a person (`external_no_response`) after 24 h without a reply.
- Two situations need a person because the data has no free flat for the family's nights. That's correct behaviour, but it means a hotel decision by a person.
- Technician notes are classified by the engine (keyword path), not the LLM. They come from partners, not guests.

---

## 3. How to maintain it

| You want to… | Do this | Then run |
|---|---|---|
| Change what happens for a kind of problem | Edit or add a rule in `rules.json` (with a `because`) | `check-config`, `replay-hero` |
| Teach a node to do something itself | Add a skill to its module in `core/roles/` and return `done / handoff / wait / human` | `check-config` |
| Change limits, edges, wait times or human reasons | `nodes.json` | `check-config` |
| Add a contact, technician or owner | Data (people / property contacts); `directory.mjs` finds it | — |
| Add knowledge the system should use | Add a fact to `facts.extracted.json` (or run the `FACT_EXTRACTOR` prompt on the source) | `replay-hero` |
| Review what the network learned | `learned/learned.json` or `store.get('learning')`; approve proposed lessons with `learner.approve(id)`; delete a bad lesson from the file | `check-config`, `test-learning` |
| Change a guest message | The template in `rules.json → guestMessages`, using variables from `engine.messageVars` (all data-derived) | `test-scenarios` |
| Improve understanding | General definitions in `prompts.mjs`; keyword fallback in `classify.mjs` | `test-scenarios` (with and without `--no-llm`) |

Things to watch:
- `metrics.humanQueue` and `byReason`. Tasks that go to a person with reason `no_skill` are the list of skills to build next.
- Tickets of type `fix_knowledge`. The system drafts the fixes; a person approves them.
- `guardRejected` on guest messages, which means the LLM tried to promise something not in the decision. If it happens often, tighten `GUEST_REPLY`, but generally, never for one case.

### ⚠️ Placeholder values: not confirmed, must be checked with Arbio before real use

These numbers and behaviours are **our assumptions**, chosen so the system runs. They are **not Arbio policy**. Each one is a single value in one file, so changing it later is a one-line edit.

| Value (placeholder) | Where | What it controls |
|---|---|---|
| **8 minutes** of team time per task the network does automatically | `nodes.json → timeSaved.minutesPerAutoTask` | The "Team time saved" estimate on the console |
| Compensation **10% / 20% / 35% / 50%** of the nightly rate per affected night (low / medium / high / urgent) | `nodes.json → compensation.pctPerNight` | How much a guest gets back |
| Severity per case (heating = high, wifi = medium, amenity = low, pests = refund of remaining nights, parking = refund of the paid extra) | `nodes.json → compensation.byCase` | Which percentage applies |
| Affected nights = **1** unless known | `roles/common.mjs → compensation()` | Duration in the compensation formula |
| Guest Communication may compensate up to **50 EUR** | `nodes.json → nodes.guest_comm.limits` | Above this, hand to Guest Experience |
| Guest Experience may approve up to **300 EUR** | `nodes.json → nodes.guest_experience.limits` | Above this, a senior person and Finance decide |
| Response times: urgent **30 min**, high **2 h**, medium **same working day (18:00)**, low **24 h**; evenings and weekends roll to **next working day 12:00** | `rules.json → sla`, `engine.dueAt()` | Ticket due times (HOW_WE_WORK only says "at once / 2 h / same day / 24 h") |
| Wait for external replies: technician **2 h**, building management **1 h**, owner **24 h** | `nodes.json → externalWaitMinutes` | When a person must phone and chase |
| Lock battery "low" at **≤ 20%**; act if a guest arrives within **24 h** | `facts.mjs → LOW_BATTERY`, rule `R-LOCK-BATTERY-ARRIVAL` | Proactive battery alerts |
| Knowledge "old" after **365 days**; repeat issue = same topic within **60 days** | `facts.mjs → STALE_DAYS`, repeat window | Outdated-knowledge and repeat-issue flags |
| Door-code changes handled **7 days** ahead; affected bookings up to **3 days** after the change | `engine.scan()` | Proactive code updates |
| Late check-out is **paid by payment link** when no same-day arrival; early check-in is **not charged** | `roles/guest_comm.mjs → check_cleaning_plan` | Arbio's own pages disagree on whether early check-in is free |
| PM can **buy missing items** (cot, high chair…) from petty cash without approval | `roles/property_management.mjs → buy_item` | Item requests |
| Refunds "show within **5 business days**" | `roles/back_office.mjs → execute_refund` | Text in the refund message |
| Replacement flat = same city and **enough max occupancy** (bed types and category not checked yet) | `roles/common.mjs → findReplacement()` | Moves and double bookings |
| How long an empty flat stays blocked after a move | not modelled | Arbio's own pages disagree |
| Learning: **2** identical human resolutions (or **1** marked "teach") create a lesson; answers match on **≥ 2 shared keywords** or **≥ 25%** overlap | `nodes.json → learning` | How fast the network learns |
| Facts from emails and knowledge are a **hand-checked cache** in LLM output format, not yet produced by the LLM extractor | `core/facts.extracted.json` | What the engine "knows" from free text |
| Time zone fixed at **+01:00** (winter time, Berlin and Vienna) | `engine.mjs → OFFSET_MS` | Times after a daylight-saving change |

Questions for the mentors are in the team guide, §11.

---

## 4. How to scale it

- **More teams:** add a `nodes.json` entry, a role module and `ROLE_MODULES[id]`. Nothing else changes; edges control who can hand work to whom.
- **More cities and buildings:** nothing is coded per place. The directory resolves technicians by city and contacts by property, and facts attach to unit, building or property ids.
- **More volume:**
  - Nodes are independent handlers with their own inbox in the shared state, so each one can run as its own worker or queue consumer.
  - The store can move to Postgres or Redis using the same paths. `subscribe` maps onto realtime channels or SSE.
  - LLM calls are per signal, per support answer and per reply, so they can be cached, batched, or sent to a cheaper model for classification.
- **Node agents:** for open-ended tasks, a node can hand a task to an LLM agent using `nodeAgentPrompt(nodeId, cfg, skills)`. That agent can return only the same four outcomes, so the network contract stays the same.
- **Learning loop:** built (section 2.5). Next steps: an approval screen for proposed lessons; a lesson that keeps getting overridden is retired; the shared `learned.json` moves to the database so every instance learns from every person.
- **Next steps:** run the `FACT_EXTRACTOR` over new emails and notes as they arrive (today the extracted facts are a checked cache); persist cases and events in a database (e.g. ClickHouse) so they survive restarts and power analytics; real sign-in with two-factor codes for the team; rebuild the case and console views with DOM methods to close the Aikido finding.

---

## 5. Files

```
core/
  world.mjs         data loader: hierarchy inheritance, joins, indexes
  facts.mjs         extracted + derived facts (broken amenities, weak batteries, double bookings, repeat repairs, contradictions)
  facts.extracted.json  cache of LLM-format facts from emails/knowledge
  classify.mjs      keyword classifier (offline fallback) + date extraction
  understand.mjs    LLM classification, multi-problem split
  rules.json        the rulebook + guest message templates
  rules.mjs         rule evaluator (explainable)
  engine.mjs        incidents, tickets, scope promotion, proactive scan, transitions
  state.mjs         shared state store (blackboard)
  node.mjs          node base class
  network.mjs       orchestrator: routing, handoffs, waits, deadlines, closing
  nodes.json        team nodes, edges, limits, human reasons, wait times, compensation config
  directory.mjs     contacts / technicians / on-call / limits from data
  roles/            skills per role: guest_comm, property_management, back_office (GE, Central Ops, FinOps, cleaning), external
  support.mjs       grounded support answers + offline playbooks + item finder
  prompts.mjs       all LLM prompts + output schemas
  llm.mjs           Bedrock Converse client (bearer token, structured output)
  replay.mjs        replay clock over the situations' timed events (used by the test scripts; the UI runs in real time)
  learning.mjs      learning loop: human resolutions → learned answers, skills, rules
  partners.mjs      Tavily (web search), Gemini (images), Gradium (speech-to-text, text-to-speech) over plain HTTPS
  photos.mjs        guest photos: Gemini reading → added to the message the network routes on
server.mjs          UI server: guest and team sessions (demo), JSON API, live updates (SSE), guest chat, photos, voice
ui/                 index.html, styles.css, app.js (shell, /team routing, live updates), views/ (login, console, cases, queue, chat, chatbox, learned, guest)
docs/               aikido-scan.webp (security scan result)
package.json        scripts (npm start / check / test); no dependencies, lock file included for Aikido
DATA_PROCESSING.md  how the raw data becomes the knowledge graph and facts
TESTING.md          step-by-step test guide for both logins
scripts/            check-world, check-config, replay-hero, test-scenarios, test-learning, inspect-state
learned/            learned.seed.json (empty start); learned.json is written as people teach the network
```
