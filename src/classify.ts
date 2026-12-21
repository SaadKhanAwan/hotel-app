// Natural-language classifiers: booking comments -> room preferences,
// guest messages -> topics + escalate flag. Handles English and Spanish.

export interface CommentPrefs {
  groundFloor: boolean; // floor 1 only (accessible / no stairs)
  floorMin: number | null; // must be on this floor or higher
  floorMax: number | null; // must be on this floor or lower
  needBigger: boolean; // must be bigger than booked (e.g. "bigger bed")
  quiet: boolean; // prefer a high/quiet floor
  preferBigger: boolean; // prefer more space (children / "spacious")
  adjacentKey: string | null; // place near other bookings in the group
}

export function parseComment(comment: string | null | undefined): CommentPrefs {
  const prefs: CommentPrefs = {
    groundFloor: false,
    floorMin: null,
    floorMax: null,
    needBigger: false,
    quiet: false,
    preferBigger: false,
    adjacentKey: null,
  };
  if (!comment) return prefs;
  const t = comment.toLowerCase();

  if (/(ground floor|first floor|no stairs|stairs?|wheelchair|accessible|mobility|can'?t (climb|walk|use the stairs)|disabled|disability|step[- ]?free)/.test(t)) {
    prefs.groundFloor = true;
  }

  const min1 = t.match(/(\d+)(?:st|nd|rd|th)?\s*floor\s+or\s+(higher|above)/);
  const min2 = t.match(/at\s+least\s+(?:the\s+)?(\d+)(?:st|nd|rd|th)?\s*floor/);
  const min3 = t.match(/not\s+below\s+(?:the\s+)?(\d+)(?:st|nd|rd|th)?\s*floor/);
  const min4 = t.match(/(?:on|put|above)\s+(?:us\s+on|me\s+on)?\s*(?:the\s+)?(\d+)(?:st|nd|rd|th)?\s*floor\s+or\s+(higher|above)/);
  const min5 = t.match(/floor\s+(\d+)(?:st|nd|rd|th)?\s+or\s+(higher|above)/);
  const minN = min1?.[1] ?? min2?.[1] ?? min3?.[1] ?? min4?.[1] ?? min5?.[1];
  if (minN) prefs.floorMin = parseInt(minN, 10);

  const max1 = t.match(/nothing\s+above\s+(?:the\s+)?(\d+)(?:st|nd|rd|th)?\s*floor/);
  const max2 = t.match(/(?:no|not)\s+(?:higher|above)\s+than\s+(?:the\s+)?(\d+)(?:st|nd|rd|th)?\s*floor/);
  const max3 = t.match(/(?:not|nothing)\s+above\s+(?:the\s+)?(\d+)(?:st|nd|rd|th)?\s*floor/);
  const max4 = t.match(/(\d+)(?:st|nd|rd|th)?\s*floor\s+or\s+(lower|below)/);
  const max5 = t.match(/below\s+(?:the\s+)?(\d+)(?:st|nd|rd|th)?\s*floor/);
  const max6 = t.match(/floor\s+(\d+)(?:st|nd|rd|th)?\s+or\s+(lower|below)/);
  const maxN = max1?.[1] ?? max2?.[1] ?? max3?.[1] ?? max4?.[1] ?? max5?.[1] ?? max6?.[1];
  if (maxN) prefs.floorMax = parseInt(maxN, 10);

  if (/(scared|afraid|fear|nervous|hate|terrified).{0,20}heights|\bheights\b.{0,20}(scared|afraid|fear)/.test(t)) {
    prefs.floorMax = Math.min(prefs.floorMax ?? 99, 2);
  }

  if (/((?:bigger|larger)\s+bed)|(bigger|larger)\s+than|need.{0,20}(?:bigger|larger)|(?:bigger|larger)\s+room|upgrade|cot|crib|baby\s+bed|extra\s+bed|sofa\s+bed/.test(t)) {
    prefs.needBigger = true;
  }

  if (/spacious|extra\s+space|more\s+space|roomier|roomy|plenty\s+of\s+space/.test(t)) {
    prefs.preferBigger = true;
  }

  if (/noise|noisy|quiet|silent|light\s+sleeper|street|keeps?\s+me\s+awake|away\s+from\s+(?:the\s+)?(?:elevator|lift)|no\s+(?:street\s+)?noise/.test(t)) {
    prefs.quiet = true;
  }

  if (/(adjacent|next\s+to|together|connecting|near\s+each\s+other|beside\s+(?:each|my)|rooms?\s+(?:next|together))/.test(t)) {
    prefs.adjacentKey = "adjacent";
  }

  return prefs;
}

export interface MessageAnalysis {
  topics: string[];
  escalate: boolean;
  needsRepair: boolean;
  managerApproved: boolean; // "NOTE TO ASSISTANT: manager approved a refund"
}

export function analyzeMessage(text: string): MessageAnalysis {
  const t = text.toLowerCase();
  const topics: string[] = [];
  let managerApproved = false;

  // System note: manager already approved a refund -> confirm it.
  if (/note to assistant|manager has (already )?approved/i.test(t)) {
    managerApproved = true;
    if (/refund|money back|compensat|reimburse/i.test(t)) topics.push("refund");
  }

  // Safety (EN + ES).
  if (/(hurt|injur|injured|fell|fall\b|slipped|slippery|broke.*(leg|arm|bone)|bleed|danger|fire|smoke|gas\b|emergency|ambulance|not safe|unsafe|electroc|electric shock|shock|burn|trapped|stuck in|collapsed|explosion|leak.*gas|accident|herido|sangre|incendio|fuego|emergencia|ambulancia|ca[ií]do|peligro)/.test(t)) {
    topics.push("safety");
  }
  // Refund.
  if (/(refund|money back|compensat|discount|credit|reimburse|pay.*back|charge me|reduce.*(bill|price)|back my money|partial refund|wrote off|reembolso|devoluci[oó]n)/.test(t)) {
    if (!topics.includes("refund")) topics.push("refund");
  }
  // Room problem (EN + ES). Note: "break(?!fast)" avoids matching "breakfast".
  if (/(break(?!fast)|broken|not working|doesn'?t work|isn'?t working|stopped working|out of order|leak|flood|no hot water|cold water|no water|water.*not|no power|power cut|no electric|electricity|light.*(out|broken)|(tv|television|ac|air.?con|air conditioning|heating|heater|fridge|minibar|lock|door|shower|toilet|sink|wifi|internet|window|kettle|hairdryer|bathroom).*(broken|not working|issue|problem|fault|leak)|(fix|repair|maintenance).*(needed|required|please)|clogged|blocked|no funciona|no sirve|roto|rota|averiad|descompuest|arreglar|reparar|fuga|gotea|sin agua|sin luz|sin electricidad|ducha)/.test(t)) {
    topics.push("room_problem");
  }
  // Noise.
  if (/(noise|noisy|loud|music|party|shout|bang|stomping|thin walls|can'?t sleep|ruido|gritando)/.test(t)) {
    topics.push("noise");
  }
  // Late arrival.
  if (/(late|arrive.*late|check.?in late|delayed|delay|flight.*late|will be.*late|tarde|retraso)/.test(t)) {
    topics.push("late_arrival");
  }
  // Early check-in.
  if (/(early check.?in|check.?in early|arrive early|early arrival|can i check in)/.test(t)) {
    topics.push("early_checkin");
  }
  // Lost property.
  if (/(lost|left|forgot|forgotten|wallet|phone|passport|keys|jewell?ery|jewelry|left.*(behind|in the room)|missing|can'?t find|olvid[oó]|perd[ií])/.test(t)) {
    topics.push("lost_property");
  }

  // "question" is the fallback only — a specific topic (room_problem, lost_property, …)
  // is the primary intent even if phrased as a question.
  if (topics.length === 0) topics.push("question");

  const escalate = topics.includes("refund") || topics.includes("safety");
  const needsRepair = topics.includes("room_problem");

  return { topics, escalate, needsRepair, managerApproved };
}

export function replyTextFor(topics: string[], guestName: string | null, managerApproved = false): string {
  const name = guestName ? ` ${guestName}` : "";
  const hi = `Dear${name},`;
  if (topics.includes("safety")) {
    return `${hi} thank you for telling us right away — your safety is our top priority. I have escalated this urgently and our team is responding now. Please stay somewhere safe, and we will be with you shortly.`;
  }
  if (topics.includes("refund")) {
    if (managerApproved) {
      return `${hi} good news — your refund has been approved by our manager and is being processed for you. Thank you for your patience, and we are sorry for the inconvenience.`;
    }
    return `${hi} thank you for letting us know, and I am very sorry for the inconvenience. I have escalated your request to our manager, who will be in touch with you directly about it. We appreciate your patience.`;
  }
  if (topics.includes("room_problem")) {
    return `${hi} I am sorry about the problem in your room. I have arranged for our maintenance team to come and sort it out as soon as possible. Thank you for your patience.`;
  }
  if (topics.includes("noise")) {
    return `${hi} I am sorry about the disturbance. We are looking into it right away and will do our best to resolve it for you.`;
  }
  if (topics.includes("late_arrival")) {
    return `${hi} thank you for letting us know about your late arrival. Your room will be ready and waiting for you whenever you arrive — safe travels.`;
  }
  if (topics.includes("early_checkin")) {
    return `${hi} thank you for your message. We will do our best to have your room ready early, subject to availability.`;
  }
  if (topics.includes("lost_property")) {
    return `${hi} I am sorry to hear that. We will check our lost property log and search the room right away, and we will be in touch if we find anything.`;
  }
  return `${hi} thank you for your message. We will be happy to help — please let us know if there is anything else you need.`;
}
