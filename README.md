# arbio-app: guest problem to fixed, solved by a network of team nodes

Big Berlin Hack 2026, Arbio track. Each Arbio team is a node that solves its part of a guest problem automatically. Work is handed from node to node, and a person is involved only for an explicit, listed reason.

There are no installs: it runs on plain Node 20. The data is read from `../arbio-bbh-2026/data`, or from `DATA_DIR` if set.

### Run the UI

```bash
node server.mjs            # → http://localhost:3000 (live LLM from .env; add --offline to force the fallback)
```

**Step-by-step test guide, guests to use and supported questions: [TESTING.md](TESTING.md).**

Sign in from the top-bar switch:
- **Guest:** booking number + last name, or tap a demo guest. Sees only their own stay: a chat in their language and the status of their requests.
- **Arbio team:** any email and password (demo), plus "My team". Five tabs:
  - **Console:** live team-node graph, replay clock, metrics, and a live feed of what happened and why.
  - **Cases:** a timeline per case, the rules that fired with their reasons, work per team, and messages.
  - **Human queue:** only the tasks that need a person, each with a brief. Resolve one and tick "do this automatically next time" to teach the network.
  - **Guest chat:** write as any demo guest through the live pipeline.
  - **Learned:** answers, skills and rules the network learned; approve or reject proposed ones.

The server holds one engine, network and learner in memory, and pushes every change in the shared state to the browser. No installs, no build step: `server.mjs` plus plain HTML, CSS and JS in `ui/`. Lessons taught in the UI are saved to `learned/learned.json`, which is git-ignored. Test scripts always start from the empty seed.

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

The `.env` file is git-ignored. It holds `BEDROCK_LLM_MODEL_ID`, `AWS_BEARER_TOKEN_BEDROCK` and `Runtime_endpoint`; it currently points to Qwen3-235B on Bedrock, eu-central-1.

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

## 2. Architecture

### 2.0 System overview

```mermaid
flowchart TB
    subgraph IN["Signals"]
        G["Guest messages<br/>Airbnb · Booking · WhatsApp · email"]
        E["Ops emails<br/>building mgmt · owners · technicians"]
        D["Device events<br/>smart locks · batteries"]
        C["Clock<br/>replay or live time"]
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

There is one state tree. The engine, the nodes, the replay clock, the scripts and a future UI all read and write it.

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
| `SUPPORT_ANSWER` | Answers guest questions from the flat's own data, with source ids | Trust order for conflicting sources (newest repair record wins); internal notes never repeated |
| `GUEST_REPLY` | Turns the decision into a message in the guest's language | DONE / IN PROGRESS / MAY OFFER / TEMPLATE lists. **`checkPromises` rejects any time, amount or "final" claim not in the approved material and falls back to the template** |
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

When the same ticket was resolved the same way **`minExamples` times** (or once with `teach: true`), the network creates one of three kinds of lesson:

| Lesson | What it is | Used where |
|---|---|---|
| **Learned answer** (`L-ANS-…`) | A guest question no data source could answer, plus the person's reply as a template | `answer_guest` checks learned answers before escalating, so the next guest in scope gets it automatically |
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
- **Next steps:** a UI showing the node graph, ticket board and replay clock, live-updated by subscribing to the store. LLM fact extraction across all emails and knowledge. A guest status page from `views.guests`.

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
  replay.mjs        replay clock over situations' timed events
  learning.mjs      learning loop: human resolutions → learned answers, skills, rules
server.mjs          UI server: sessions (demo), JSON API, live updates (SSE), replay controller, guest chat
ui/                 index.html, styles.css, app.js (shell, routing, live updates), views/ (login, console, cases, queue, chat, learned, guest)
scripts/            check-world, check-config, replay-hero, test-scenarios, test-learning, inspect-state
learned/            learned.seed.json (empty start); learned.json is written as people teach the network
```
