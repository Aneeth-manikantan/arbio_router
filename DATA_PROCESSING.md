# How we process the data

The hackathon repo ([arbio-bbh-2026](https://github.com/Namainchick/arbio-bbh-2026)) gave us **only data**: 11 JSON files describing one Saturday morning at Arbio (snapshot **Sat 28 Nov 2026, 10:00, Berlin**). No code, no database.

This document explains, step by step, how we turn those files into something the team-node network can use to answer guests.

```
 11 raw JSON files
        │
        ▼
 1. Load ─────────────── read every file into memory
        │
        ▼
 2. Link ─────────────── connect records by their ids (the knowledge graph)
        │
        ▼
 3. Inherit ──────────── a flat gets what its building / property / city says
        │
        ▼
 4. Facts ────────────── turn text and data into short, tagged facts
        │
        ▼
 5. Ask ──────────────── rules, teams and the LLM ask questions about a flat or a guest
```

Everything runs in memory with plain Node.js — no database, no installs. Loading takes well under a second.

---

## 0. What the data looks like

| File | What's in it | Count |
|---|---|---|
| `properties.json` | The **layers above a flat**: city → property → building, with access info, house rules, contacts, nearby places | 11 |
| `units.json` | The **flats**: wifi, heating, equipment (and whether it works), check-in steps | 10 |
| `reservations.json` | **Bookings**: guest, dates, party size, channel, state | 95 |
| `conversations.json` | **Chat history** between guests and Arbio | 39 |
| `cleaning_and_repairs.json` | **Jobs**: cleanings and repairs, past and planned | 99 |
| `knowledge.json` | **Knowledge entries**: how-tos written by the team (some are outdated) | 18 |
| `people.json` | **Teams, technicians, owners, building managers** | 33 |
| `smart_locks.json` | **Door locks**: battery level, access codes per booking | — |
| `emails.json` | **Inbox**: e.g. the building manager announcing heating work | 5 |
| `situations.json` | The **14 hackathon scenarios** (used only to pick demo guests and to test) | 14 |
| `_meta.json` | The snapshot time and timezone | — |

Think of it as a small company's database, exported as separate files.

---

## 1. Load: read the files

`core/world.mjs → loadWorld()` reads all files once at startup and keeps them in memory as `world.raw`.

---

## 2. Link: build the knowledge graph

The files point at each other with ids. For example, a reservation says `unitResourceId: "unt-…"`, and a repair job says which unit and which reservation it belongs to.

We turn those ids into **lookup tables** (indexes), so any piece of the system can jump from one thing to a related thing instantly:

```
                       ┌──────────── city ────────────┐
                       │  (nearby places, city notes)  │
                       └──────────────┬───────────────┘
                                   property
                         (house rules, owner, contacts)
                                      │
                                   building
                          (door code, building manager)
                                      │
     knowledge ───────────────────── FLAT ─────────────── smart lock
     (how-tos)                        │                   (battery, codes)
                                      │
            repairs & cleanings ──────┼────── reservations ──── conversation
                                      │        (guest, dates)     (chat)
                                   people
                       (technicians, owners, on-call)
```

The indexes we build (all in `world`):

| Question the system asks | Index |
|---|---|
| "Which flat is this?" | `unitById` |
| "Which booking is this?" | `reservationById` |
| "Who is staying in this flat on that day?" | `reservationsByUnit`, `reservationOn()`, `arrivalsOn()`, `nextArrival()` |
| "What did this guest write before?" | `conversationByRsv` |
| "What repairs or cleanings did this flat have?" | `jobsByUnit`, `jobsByRsv` |
| "Which lock and code belong to this booking?" | `locksForUnit()`, `codesByRsv`, `codesByDevice` |
| "Which other flats are in the same building?" | `unitsByBuilding` |
| "Which how-tos apply to this flat?" | `knowledgeForUnit()` (flat + building + property + city) |
| "Who is this person / team?" | `personById`, `personByName`, `teams` |

This web of linked records is our **knowledge graph**. It's not a graph database: it's the same idea (things + connections) kept as simple maps in memory, which is fast and enough for this size.

---

## 3. Inherit: what applies to a flat

A lot of information is not written on the flat itself. The **building** has the door code, the **property** has the house rules and the owner, the **city** has nearby places.

`world.resolveUnit(unitId)` walks up the chain and merges it into one complete picture of the flat:

```
city  →  property  →  building  →  flat
                                   ▲
         the closest layer wins: if the flat says something itself,
         that overrides what the building or city says
```

Example: check-in steps come from all layers (building door, then flat door), but the wifi password comes only from the flat.

The result for each flat contains: name, building / property / city, heating type (central or own boiler), wifi, equipment, check-in steps, notes, house rules, parking, contacts and maximum guests. It's cached, so each flat is only worked out once.

---

## 4. Facts: what the system "knows"

Raw records are long and hard to reason about. So we turn them into **facts**: one short sentence each, linked to a flat / building / property, with **tags** the rules can check.

Every fact has the same shape:

```json
{
  "text": "HV Brandl replaces the central heating pump in the Lindenhof front building on Sat 28.11, 08:00–16:00: no hot water and no heating.",
  "appliesTo": { "scope": "building", "id": "bld-…" },
  "validFrom": "2026-11-28T08:00", "validUntil": "2026-11-28T16:00",
  "tags": ["planned_maintenance", "no_heating", "no_hot_water", "building_issue"],
  "source": "email",
  "evidence": "am Samstag, 28.11.2026, von 08:00 bis ca. 16:00 Uhr …"
}
```

There are two kinds (22 facts in total today).

### a) Extracted facts: from free text (11)

Emails, knowledge entries and notes are written for people, in German or English. We read them and pull out the facts that matter:

| From | Count | Example |
|---|---|---|
| Emails | 4 | Heating work in the front building today; new door code from 1 December; a boiler quote; a noise complaint |
| Knowledge | 4 | Front-building heating is run by the building manager, not Arbio; mould history in Garden Flat 02 |
| Property notes | 2 | The owner wants a call before any repair over 300 EUR; another owner must be told before anyone enters |
| Flat notes | 1 | No pets in the whole Lindenhof |

These are stored in `core/facts.extracted.json`, in exactly the shape the LLM extractor (`FACT_EXTRACTOR` prompt in `core/prompts.mjs`) produces. Keeping them as a file means the demo starts instantly and always has the same facts. Run the extractor again when new emails or notes arrive.

### b) Derived facts: computed from the data (11)

Some facts are not written anywhere — we work them out by checking the data against itself (`core/facts.mjs → buildFacts()`):

| Check | Tag | Example |
|---|---|---|
| Equipment marked not working | `amenity_unavailable` | "Washing machine in Kanalblick Loft is out of order" |
| Lock battery under 20% | `low_lock_battery` | "Front door lock battery at 12%" |
| Two active bookings overlap | `double_booking` | "Robert Kline and Mei Tanaka overlap 4–6 Dec" |
| Same kind of repair in the last 60 days | `history:wifi`, `repeat_issue` | "Boiler repaired twice this month" |
| A how-to is contradicted by a newer repair | `kb_outdated` | "The internet how-to still mentions the old router" |
| A how-to is over a year old | `kb_old` | "Last edited June 2025 — review" |
| An auto-reply promised something that isn't true | `wrong_promise`, `contradiction` | "We told the guest the washing machine works — it doesn't" |

### Picking the right facts

`factsFor(world, facts, { unitId, reservationId, at })` returns only the facts that apply to **this flat** (or its building, property or city) **at this moment** (between `validFrom` and `validUntil`). That's what a rule or the LLM sees — never the whole pile.

---

## 5. Ask: how the rest of the system uses it

Once the data is loaded, linked and turned into facts, every other part just **asks questions**:

| Part | What it asks | Example |
|---|---|---|
| **Classifier** (LLM) | Who is this guest, which flat, what's open? | "Henrik, Kanalblick Work and Stay, works remotely" |
| **Rulebook** (`rules.json`) | Which facts and cues are true? | `facts has no_heating` + `cues.cold` → building incident, no technician |
| **Team nodes** (skills) | What does the flat say, who do I contact? | Property Management looks up the heating technician for Berlin |
| **Directory** (`directory.mjs`) | Who is the technician, owner, building manager, on-call? | Found from `people.json` and the property's contacts — never hardcoded |
| **Support answer** (LLM) | What do the flat, house rules, how-tos and repairs say about the question? | "What's the wifi password?" → the current one, and flags the outdated how-to |
| **Guest reply** (LLM) | What was done, what's in progress, what may we offer? | A reply in the guest's language, without internal dates or team names |

```
guest message ──► who / which flat? (graph) ──► which facts apply? ──► rules pick teams ──► teams act ──► reply
```

---

## Live state on top of the data

The data files are **never changed**. Everything that happens while the app runs is kept separately in memory (`core/state.mjs`):

| What | Where |
|---|---|
| New guest messages, cases, team tasks, replies, metrics | In memory: cleared when the server restarts |
| The clock | Starts at the snapshot time (Sat 28 Nov 10:00) and moves in real time |
| Lessons learned from people (answers, skills, rules) | `learned/learned.json`: kept across restarts |

So the data is the **starting world**, and the app plays forward from there.

---

## Using different data

Point the app at another folder with the same files:

```bash
DATA_DIR=/path/to/other/data node server.mjs
```

To check that the data loads and links correctly:

```bash
node scripts/check-world.mjs
```

---

## Where to look in the code

| Step | File |
|---|---|
| Load, link, inherit | `core/world.mjs` |
| Facts (extracted + derived), facts per flat | `core/facts.mjs`, `core/facts.extracted.json` |
| Fact extraction prompt | `core/prompts.mjs` → `FACT_EXTRACTOR` |
| Contacts and technicians | `core/directory.mjs` |
| Rules that read the facts | `core/rules.json`, `core/rules.mjs` |
| Live state | `core/state.mjs` |
