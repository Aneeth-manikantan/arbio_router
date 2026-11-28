# Testing guide

## Start

```bash
cd arbio-app
node server.mjs        # → http://localhost:3000   (add --offline if Bedrock is unreachable)
```

- **Wait about 40 seconds** after starting. The live model reads the 10:00 snapshot first.
- **Test both logins side by side:** a normal browser window for the team, a private window for the guest.
- **Replies take 5–15 seconds.**
- **Restarting** resets the day to Sat 28 Nov 10:00 and signs everyone out.

Pick **Guest** or **Arbio team** with the switch at the top right of the login page.

---

## 1. Guest login

**Sign in:** booking number + last name, or tap a demo guest chip.

**Check on every message:**
- you get a reply, in the language you wrote in
- the **Requests** panel updates with a plain status
- the reply never shows team names, internal notes, repair dates or other guests

### Guests

| Booking | Last name | Guest | Flat |
|---|---|---|---|
| `5147351108` | `Zielińska` | Anna (toddler, boiler problems) | Lindenhof Loft 31 |
| `HM5XXWHBJE` | `Whitfield` | Sarah | Lindenhof Balcony 21 (front building) |
| `HMW3M7A4R4` | `Moreau` | Camille (daughter with asthma) | Lindenhof Garden Flat 02 |
| `HMBX94LK7E` | `Medina` | Carlos | Kanalblick Loft |
| `DIR-90257` | `Lund` | Henrik (works remotely) | Kanalblick Work and Stay |
| `HM4KECX4WC` | `Hoffmann` | Markus | Hofgarten Family 7 |
| `DIR-62407` | `Mehta` | Arjun | Hofgarten Classic 3 |
| `HMAWFXDA49` | `Laurent` | Chloé | Stadtbahn Studio |
| `5102233713` | `Pendlebury` | Rhys | Hofgarten Penthouse |
| `HMBAJQ833V` | `Garrity` | Owen (stay already over) | Lindenhof Loft 31 |
| `5103632256` | `Brenner` | Julia | Lindenhof Balcony 21 |
| `5191412281` | `Bianchi` | Laura (Italian, baby) | Hofgarten Classic 3 |
| `5170678406` | `Johansson` | Sven (fresh guest) | Lindenhof Garden Flat 02 |
| `HMJ8ZV5C76` | `Gruber` | Andreas (fresh guest) | Lindenhof Studio 11 |
| `HMRJEJ2Y7D` | `Steiner` | Florian (fresh guest) | Hofgarten Family 7 |

Any of the 95 bookings in the data works.

### A. Answered automatically

| Guest | Booking / last name | Message | Expected reply |
|---|---|---|---|
| Henrik | `DIR-90257` / `Lund` | "What's the wifi password?" | The **current** network and password (outdated knowledge flagged for the team) |
| Andreas | `HMJ8ZV5C76` / `Gruber` | "I arrive around midnight, how do I get in?" | Check-in steps + backup key box |
| Andreas | `HMJ8ZV5C76` / `Gruber` | "Can we leave our bags before check-in?" | No storage in the building + nearby options |
| Laura | `5191412281` / `Bianchi` | "Avete un lettino e un seggiolone?" | Italian: cot from storage in the building, high chair ordered |
| Julia | `5103632256` / `Brenner` | "Darf ich meinen Hund mitbringen?" | No pets here; free cancellation offered |
| Florian | `HMRJEJ2Y7D` / `Steiner` | "Darf ich meinen Hund mitbringen?" | Yes, with a pet fee (different flat, different rule) |
| Carlos | `HMBX94LK7E` / `Medina` | "Does the flat have a washing machine?" | Yes, but it's out of order right now |
| Sven | `5170678406` / `Johansson` | "My wife has allergies, is the flat dry?" | Honest, no repair dates, alternative flat offered |
| Anyone | any booking | "What time is check-out?" / "Are shops open on Sunday?" | From the house rules and city notes |

### B. Problems the network routes to teams

| Guest | Booking / last name | Message | Expected |
|---|---|---|---|
| Sarah | `HM5XXWHBJE` / `Whitfield` | "The shower is ice cold, radiators too" | Building heating work, no technician, honest reply |
| Carlos | `HMBX94LK7E` / `Medina` | "Only 3 towels, the washing machine says defekt, where's the garage remote?" | Split into 3 cases, one combined reply |
| Sven | `5170678406` / `Johansson` | "The flat is dirty, beds not made" | Cleaner sent back, guest told |
| Andreas | `HMJ8ZV5C76` / `Gruber` | "The TV is not working" | Troubleshooting reply + repair job logged |
| Carlos | `HMBX94LK7E` / `Medina` | "The door code doesn't work, we're outside" | Backup key boxes sent at once (no person) |
| Owen | `HMBAJQ833V` / `Garrity` | "I was promised compensation, I want 40% back" | Amount from the rules, refund paid, guest told |
| Anyone with an open case | any booking | "Any news?" | A real status update with the next update time |

### C. Needs a human agent: demo the hand-over

The guest gets an immediate reply ("a colleague will get back to you by …") and a card appears in the team's **Human queue**.

| Guest | Booking / last name | Message | Why a person |
|---|---|---|---|
| Henrik | `DIR-90257` / `Lund` | "Is there a pharmacy nearby that's open on Saturday?" | Nothing in the data answers it |
| Anna | `5147351108` / `Zielińska` | "The boiler shows F.28 again, the reset didn't help, our son is freezing" | Phone call to the technician |
| Camille | `HMW3M7A4R4` / `Moreau` | "There is black mould in the bathroom and my daughter has asthma" | Someone must inspect the flat |
| Chloé | `HMAWFXDA49` / `Laurent` | "I woke up with bites, I think there are bed bugs" | Pest control; the owner must be told first |
| Markus | `HM4KECX4WC` / `Hoffmann` | "The smoke detector keeps beeping" | Someone must replace it |
| Arjun | `DIR-62407` / `Mehta` | "Can I extend my stay until 7 December?" | No free flat for those nights |
| Rhys | `5102233713` / `Pendlebury` | "A police officer came last night because of noise" | A statement must be reviewed |

---

## 2. Arbio team login

**Sign in:** any email and password (prefilled), pick **My team** (All teams = supervisor).

### What to test per tab

| Tab | Do | Expected |
|---|---|---|
| **Console** | Set **4×**, press **play** | Graph: black dots are new tickets, blue dots hand-offs, amber boxes need a person. Live feed shows each event and why. |
| | **Jump to situation → S04** | The cold shower becomes a building incident; Daniel (arriving tonight) is added to it |
| **Cases** | Open any case | Rules that fired and why, work per team, messages to the guest, facts used, timeline |
| **Human queue** | Open a card | Reason, brief, what was already done |
| **Guest chat** | Pick a guest, send a message | Same pipeline as the guest login, no window switch |
| **Learned** | After teaching (below) | New answers, skills and rules; approve the proposed ones |
| Top bar | Change **My team** | Queue and graph focus on that team |

### Resolve a human task

1. Open a card in **Human queue**.
2. Fill in any of:
   - **Reply to the guest**
   - **Hand off to** another team and task
   - **Done outside the system**
3. Optionally tick **Do this automatically next time**.
4. Click **Resolve**. The guest sees your reply, and a toast shows what was learned.

### Learning demo (both logins)

1. **Guest Henrik:** "Is there a pharmacy nearby that's open on Saturday?" → he gets an acknowledgement.
2. **Team, Human queue:** reply with a pharmacy, tick **teach**, resolve.
3. **Guest Carlos** (same building): "Any pharmacy close by open Saturday?" → answered **automatically**.
4. **Team, Learned:** the new learned answer.
5. **Team, Human queue:** "Replace smart lock batteries" → hand off to *Cleaning partner · partner job*, tick **teach**, resolve → the next battery alert needs no person.

---

## Known limits

- **Placeholder values:** compensation, limits and wait times are assumptions (see the README).
- **Only bookings from the data** can sign in.
- **Partner replies are not simulated in the UI.** Technician, owner and building-management replies only arrive through the replay.
- **Booking state is from the 10:00 snapshot.** A guest arriving later still counts as "confirmed".
- **Live replies vary slightly** between runs; routing and guards stay the same.
- **Lessons taught are kept** across restarts in `learned/learned.json`. Delete it to start fresh.
