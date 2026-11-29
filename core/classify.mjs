// Signal understanding: what is this about, and which cues does it carry?
// Deterministic keyword classifier (EN/DE/IT/FR) so the engine runs offline and the demo is repeatable.
// The LLM classifier (lib/llm) returns the same shape and replaces this for live chat input.

const CASES = [
  // order matters: first match wins
  ['emergency', /(there('?s| is) a|a big|a small|big|huge) fire|fire (in|on) (the|my|our)|on fire|burning|flames?|feuer|brennt|incendio|fuoco|incendie|smoke (in|coming|everywhere|from)|rauch in|gas (smell|leak)|smell(s)? (of )?gas|gasgeruch|burst pipe|flood(ing|ed)|wasserrohrbruch|überschwemm|sparks|stromschlag|electric shock|injur|ambulance|krankenwagen|unconscious|bewusstlos|break-?in|einbruch|someone broke in/i],
  ['general', /what('?s| is) the (wifi|wlan|internet)? ?(password|network)|wifi password|wlan passwort|password (again|for the wifi)|late arrival|arrive late|flight (is )?delayed|is (a )?late arrival fine|^(hi|hello|hola|ciao|hallo)?[!,. ]*(does|do|is there|has) (the|your)? ?(flat|apartment)? ?(have|has)? ?(a |an )?(washing machine|dryer|dishwasher|iron)/i],
  ['double_booking', /someone is living here|other people'?s things|jemand wohnt/i],
  ['pests', /bed ?bugs?|bites|wanzen|bugs at the seam|pest/i],
  ['health_hazard', /mou?ld|schimmel|asthma|inhaler/i],
  ['smoke_detector', /rauchmelder|smoke detector/i],
  ['access', /does not open|keypad blinks|cannot get in|can't get in|locked out|code .*does not work|code für die haustür|standing outside|key ?box|which code|not reachable|lock not/i],
  ['heating_hot_water', /cold shower|ice cold|hot water|warmwasser|heating|heizung|radiators?|boiler|f\.28|getting colder|very cold|cold until/i],
  ['stay_change', /another apartment: i need|proper desk/i],
  ['wifi', /internet|wi-?fi|wlan|router|fritz|vodafone|network/i],
  ['noise', /noise|loud|police|lärm|laut|music/i],
  ['cleaning_issue', /not made|trash|towels|dirty|not clean|stain|broken glasses|cigarette/i],
  ['amenity_broken', /washing machine|defekt|does not work|kaputt|broken/i],
  ['compensation', /compensation|money back|refund|get something back|% of (my|the) stay|review|parking money|open a case/i],
  ['parking', /garage|parking|parcheggi|remote/i],
  ['pet_request', /\bdog\b|hund|\bpet\b|haustier/i],
  ['item_request', /cot|lettino|seggiolone|high ?chair|crib|baby bed|luggage|bags|gepäck/i],
  ['stay_change', /stay (one more|longer|until)|extend|bleiben|late check-?out|early check-?in|come in at|one more week|check-?in/i],
];

const CUES = {
  child: /son|daughter|child|kid|baby|tochter|sohn|figlia|bambin|four year old|eight month/i,
  health: /asthma|inhaler|runny nose|sick|coughed|bites|ill\b|fieber/i,
  failedFix: /did not help|didn't help|came back|still (nothing|not|cold|broken)|immer noch|(shows|broken|failed|off) .{0,20}again|no safe temporary fix|part arrives|not enough/i,
  wantsMove: /move to another|hotel|another apartment|will not stay|not sleep there|nicht.*bleiben/i,
  wantsRefund: /money back|refund|pay for it|get something back|% of|parking money|stornieren|cancel/i,
  reviewThreat: /review|airbnb case|open a case/i,
  resolved: /^it is back|works again|it works now|fixed now|all good now|funktioniert wieder/i,
  deadline: /call at|before \d|tomorrow at|by monday|confirm today|before 18/i,
  waiting: /any news|any update|still nothing|no answer|not heard|gibt es eine antwort|hello\?\?/i,
  lowPhone: /phone has \d+% battery/i,
  night: /staircase with my suitcase|standing in the staircase/i,
};

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, mai: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, okt: 10, nov: 11, dec: 12, dez: 12, gen: 1, giu: 6, lug: 7, ago: 8, set: 9, ott: 10, dic: 12 };
/** "until Monday 7 December" / "bis 7. Dezember" / "fino al 7 dicembre" → YYYY-MM-DD (year of the snapshot). */
export function extractUntil(text, year = 2026) {
  const m = text.match(/(?:until|till|bis|fino al?|jusqu'au)\s+(?:\w+day\s+|\w+tag\s+)?(\d{1,2})\.?\s*([A-Za-zäé]{3})/i);
  if (!m) return null;
  const mon = MONTHS[m[2].toLowerCase().slice(0, 3)];
  return mon ? `${year}-${String(mon).padStart(2, '0')}-${String(m[1]).padStart(2, '0')}` : null;
}

export function classifyText(text = '') {
  const t = text.trim();
  const hit = CASES.find(([, re]) => re.test(t));
  const cues = Object.fromEntries(Object.entries(CUES).filter(([, re]) => re.test(t)).map(([k]) => [k, true]));
  const until = extractUntil(t);
  if (until) cues.extensionUntil = until;
  // Several distinct physical problems in one message → separate cases (money/stay wishes stay cues, not cases).
  const SPLITTABLE = new Set(['cleaning_issue', 'amenity_broken', 'parking', 'wifi', 'access', 'heating_hot_water', 'item_request', 'smoke_detector', 'pests', 'health_hazard', 'noise']);
  const otherCases = hit && SPLITTABLE.has(hit[0])
    ? [...new Set(CASES.filter(([c, re]) => c !== hit[0] && SPLITTABLE.has(c) && re.test(t)).map(([c]) => c))]
    : [];
  return { caseType: hit ? hit[0] : 'general', cues, otherCases, confidence: hit ? 0.75 : 0.3, by: 'keywords' };
}

/** System / world events → a case and a structured meaning, independent of wording where possible. */
export function classifySignal(signal) {
  const text = signal.text || '';
  switch (signal.kind) {
    case 'device_event':
      if (/battery critical|battery/i.test(text)) return { caseType: 'lock_battery', cues: { batteryCritical: true }, confidence: 1, by: 'event' };
      if (/not reachable/i.test(text)) return { caseType: 'access', cues: { lockUnreachable: true }, confidence: 1, by: 'event' };
      if (/code changes/i.test(text)) return { caseType: 'door_code_change', cues: {}, confidence: 1, by: 'event' };
      if (/opened with/i.test(text)) return { caseType: 'access', cues: { progress: true }, confidence: 1, by: 'event', update: true };
      break;
    case 'technician_note':
      return { ...classifyText(text), update: true, cues: { ...classifyText(text).cues, technicianReport: true } };
    case 'partner_update':
    case 'phone_call':
    case 'email':
      return { ...classifyText(text), update: true };
    case 'cleaning':
      if (/finished/i.test(text)) return { caseType: 'cleaning_issue', cues: { cleaningFinished: true }, confidence: 1, by: 'event', update: true };
      if (/still inside/i.test(text)) return { caseType: 'stay_change', cues: { cleanerBlocked: true }, confidence: 1, by: 'event', update: true };
      return { ...classifyText(text), cues: { ...classifyText(text).cues, cleanerReport: true } };
    case 'checkout':
      return { caseType: 'stay_change', cues: { checkedOut: true }, confidence: 1, by: 'event', update: true };
    case 'arrival':
      return { caseType: 'arrival', cues: { arrival: true }, confidence: 1, by: 'event', update: true };
    case 'automation':
      return { caseType: 'checkin_guide', cues: { guideSent: true }, confidence: 1, by: 'event' };
    case 'new_booking':
      return { caseType: 'new_booking', cues: {}, confidence: 1, by: 'event' };
    case 'outside_world':
      return { caseType: 'wifi', cues: { providerOutage: true, eta: (text.match(/fix (\d\d:\d\d)/) || [])[1] }, confidence: 0.9, by: 'event', update: true };
    case 'review':
      return { caseType: 'compensation', cues: { badReview: true, reviewThreat: true }, confidence: 1, by: 'event', update: true };
  }
  return classifyText(text);
}
