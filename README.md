# arbio-app: guest problem to fixed, solved by a network of team nodes

Big Berlin Hack 2026, Arbio track. Each Arbio team is a node that solves its part of a guest problem automatically. Work is handed from node to node, and a person is involved only for an explicit, listed reason.

There are no installs: it runs on plain Node 20. The data is read from `../arbio-bbh-2026/data`, or from `DATA_DIR` if set.

```bash
node scripts/check-world.mjs                  # data loads, joins and inheritance resolve
node scripts/check-config.mjs                 # every rule's ticket has a skill on its node; edges/templates valid
node scripts/replay-hero.mjs --quiet          # replay the whole day (14 situations): incidents, node stats, human queue, hero checks
node scripts/replay-hero.mjs --only=S04,S02   # full decision log for chosen situations
node scripts/test-scenarios.mjs               # 8 NEW conversations through the live LLM (Bedrock)
node scripts/test-scenarios.mjs --no-llm      # same, offline (keywords + playbooks)
node scripts/inspect-state.mjs nodes.pm metrics views.guests   # read any state variable after the replay
```

The `.env` file is git-ignored. It holds `BEDROCK_LLM_MODEL_ID`, `AWS_BEARER_TOKEN_BEDROCK` and `Runtime_endpoint`; it currently points to Qwen3-235B on Bedrock, eu-central-1. If it's missing, or `LLM_OFF=1` is set, everything falls back to deterministic keywords and playbooks.

---

## 1. What we built

**Latest results** (Qwen3 for the live run):

| Run | Result |
|---|---|
| Replay of the 14 situations (offline) | 83% of node tasks automatic (74 of 89); 15 go to a person, each with a stated reason; all 11 hero checks pass |
| 8 new sample conversations (live LLM) | 88% automatic (23 of 26). One message with three problems was split into three cases, and replies came in the guest's language (ES, IT, DE) |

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

```
            signals: guest message · email · phone/technician note · device event · clock
                                          │
                       understand.mjs (LLM CLASSIFIER, keyword fallback)
                                          │
   facts.mjs ──► engine.mjs ── rules.json (rulebook as data) ──► incidents + tickets
   (emails, knowledge, devices,          │                        (decision + "because" trace)
    contradictions, history)             ▼
                                network.mjs (orchestrator)
             ┌──────────┬───────────┬─────┴──────┬───────────┬─────────┐
         guest_comm     pm     guest_experience central_ops  finops  cleaning      ← team nodes
             │          │                                                          (core/roles/*.mjs)
             │          ├──► technician · building_mgmt · owner                    ← external nodes (wait)
             ▼          ▼
       auto | handoff (along edges) | wait (external reply / deadline) | human (listed reason + brief)
                                          │
                     state.mjs: the shared store that everything reads and writes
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

---

## 3. How to maintain it

| You want to… | Do this | Then run |
|---|---|---|
| Change what happens for a kind of problem | Edit or add a rule in `rules.json` (with a `because`) | `check-config`, `replay-hero` |
| Teach a node to do something itself | Add a skill to its module in `core/roles/` and return `done / handoff / wait / human` | `check-config` |
| Change limits, edges, wait times or human reasons | `nodes.json` | `check-config` |
| Add a contact, technician or owner | Data (people / property contacts); `directory.mjs` finds it | — |
| Add knowledge the system should use | Add a fact to `facts.extracted.json` (or run the `FACT_EXTRACTOR` prompt on the source) | `replay-hero` |
| Change a guest message | The template in `rules.json → guestMessages`, using variables from `engine.messageVars` (all data-derived) | `test-scenarios` |
| Improve understanding | General definitions in `prompts.mjs`; keyword fallback in `classify.mjs` | `test-scenarios` (with and without `--no-llm`) |

Things to watch:
- `metrics.humanQueue` and `byReason`. Tasks that go to a person with reason `no_skill` are the list of skills to build next.
- Tickets of type `fix_knowledge`. The system drafts the fixes; a person approves them.
- `guardRejected` on guest messages, which means the LLM tried to promise something not in the decision. If it happens often, tighten `GUEST_REPLY`, but generally, never for one case.

**Assumptions to confirm with the Arbio mentors:**
- compensation percentages and money limits (`nodes.json → compensation`, `limits`)
- external wait times
- whether early check-in is free or paid
- how long an empty flat stays blocked after a move

---

## 4. How to scale it

- **More teams:** add a `nodes.json` entry, a role module and `ROLE_MODULES[id]`. Nothing else changes; edges control who can hand work to whom.
- **More cities and buildings:** nothing is coded per place. The directory resolves technicians by city and contacts by property, and facts attach to unit, building or property ids.
- **More volume:**
  - Nodes are independent handlers with their own inbox in the shared state, so each one can run as its own worker or queue consumer.
  - The store can move to Postgres or Redis using the same paths. `subscribe` maps onto realtime channels or SSE.
  - LLM calls are per signal, per support answer and per reply, so they can be cached, batched, or sent to a cheaper model for classification.
- **Node agents:** for open-ended tasks, a node can hand a task to an LLM agent using `nodeAgentPrompt(nodeId, cfg, skills)`. That agent can return only the same four outcomes, so the network contract stays the same.
- **Learning loop:**
  - Human resolutions (`completeByHuman`) and overrides are logged.
  - Repeated human handling of the same ticket key means a skill should be written.
  - Repeated overrides of a rule mean a rule change should be proposed. A person approves it (`rule_change_approval`).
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
scripts/            check-world, check-config, replay-hero, test-scenarios, inspect-state
```
