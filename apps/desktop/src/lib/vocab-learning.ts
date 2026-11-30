/**
 * vocab-learning.ts — find vocabulary corrections in a transcript edit
 * (ROADMAP #10).
 *
 * When the user fixes a transcript in History, compare the text before and
 * after. A word the model keeps getting wrong in the same way ("Vyom" →
 * "Vyomesh", "pop o" → "PoPo") is a candidate for the Dictionary, which is
 * sent to the transcription engine as `customVocabulary`.
 *
 * Pure functions only. The candidate store and the UI live elsewhere.
 *
 * Why this is TypeScript rather than Rust (the roadmap spec suggested a
 * Rust module): the edit, the dictionary and the prompt all live in the
 * frontend. Rust would add an IPC round trip and nothing else.
 *
 * The filter is deliberately conservative. A false negative costs the user
 * one more manual Dictionary entry; a false positive nags them to add
 * "there" to their vocabulary. So:
 *   - Alignment ignores case and surrounding punctuation, which makes pure
 *     case and punctuation fixes disappear before they are considered.
 *   - Only short hunks are paired: 1:1, n:n up to 3 words, and merges or
 *     splits where one side is a single word ("kube control" → "kubectl").
 *     Anything longer is a rewrite, not a mis-hearing.
 *   - The two spellings must be at least 50% similar by edit distance.
 *   - The corrected word must be 3+ characters, start with a letter, and
 *     not be a common English word. Grammar fixes like their → there are
 *     exactly the false positives the common-word list exists to stop.
 */

export interface Correction {
  /** What the transcript said. */
  from: string;
  /** What the user changed it to. This is the Dictionary candidate. */
  to: string;
}

/** Longest transcript (in words) worth diffing. LCS is O(n·m). */
const MAX_TOKENS = 1500;

/** Longest hunk side, in words, still treated as one correction. */
const MAX_HUNK_WORDS = 3;

/** Minimum similarity between the two spellings, 0..1. */
const MIN_SIMILARITY = 0.5;

/**
 * Frequent English words plus the classic confusable pairs. Correcting
 * between these is grammar, not vocabulary. Lowercase.
 */
const COMMON_WORDS = new Set(
  (
    "the be to of and a in that have i it for not on with he as you do at " +
    "this but his by from they we say her she or an will my one all would " +
    "there their what so up out if about who get which go me when make can " +
    "like time no just him know take people into year your good some could " +
    "them see other than then now look only come its over think also back " +
    "after use two how our work first well way even new want because any " +
    "these give day most us is are was were been has had did does done said " +
    "very more much many such here where why thing things really should " +
    "might must shall may let still too off down yes yeah okay ok thanks " +
    "thank please sorry right left long little great small big old same " +
    "different next last own few another between through before under " +
    "again never always often something anything everything nothing " +
    "someone anyone everyone being having going doing making getting " +
    "theyre youre were wed its ive id im hes shes thats whats theres heres " +
    "lets dont doesnt didnt cant couldnt wont wouldnt shouldnt isnt arent " +
    "wasnt werent hasnt havent hadnt then than affect effect accept except " +
    "lose loose weather whether quiet quite advice advise principal " +
    "principle stationary stationery complement compliment desert dessert " +
    "where wear were ware whose whos your youre too two to hear here new " +
    "knew know no our hour week weak write right rite piece peace plain " +
    "plane brake break buy by bye cell sell flour flower meet meat " +
    "mail male pair pear sight site cite tail tale wait weight way weigh " +
    "which witch would wood one won sun son see sea"
  ).split(/\s+/),
);

/** Strip leading and trailing characters that are not letters or digits. */
export function cleanToken(token: string): string {
  return token.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
}

function tokenize(text: string): string[] {
  return text.split(/\s+/).filter((t) => cleanToken(t).length > 0);
}

/** Comparison key: what makes two tokens "the same word". */
function keyOf(token: string): string {
  return cleanToken(token).toLowerCase();
}

/** Classic Levenshtein distance. Inputs here are short (a few words). */
export function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
    }
    prev = cur;
  }
  return prev[b.length];
}

/** 1 for identical, 0 for nothing in common. */
export function similarity(a: string, b: string): number {
  const longest = Math.max(a.length, b.length);
  if (longest === 0) return 1;
  return 1 - editDistance(a, b) / longest;
}

/**
 * Hunks of the edit: runs of old tokens replaced by runs of new tokens,
 * between words that stayed the same. Computed with an LCS table over
 * case- and punctuation-insensitive keys.
 */
function hunks(
  before: string[],
  after: string[],
): Array<{ removed: string[]; added: string[] }> {
  const a = before.map(keyOf);
  const b = after.map(keyOf);
  const n = a.length;
  const m = b.length;

  // lcs[i][j] = LCS length of a[i..] and b[j..], as a flat array.
  const width = m + 1;
  const lcs = new Uint16Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i * width + j] =
        a[i] === b[j]
          ? lcs[(i + 1) * width + j + 1] + 1
          : Math.max(lcs[(i + 1) * width + j], lcs[i * width + j + 1]);
    }
  }

  const out: Array<{ removed: string[]; added: string[] }> = [];
  let removed: string[] = [];
  let added: string[] = [];
  const flush = () => {
    if (removed.length > 0 || added.length > 0) out.push({ removed, added });
    removed = [];
    added = [];
  };

  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) {
      flush();
      i++;
      j++;
    } else if (
      j < m &&
      (i >= n || lcs[i * width + j + 1] >= lcs[(i + 1) * width + j])
    ) {
      added.push(after[j++]);
    } else {
      removed.push(before[i++]);
    }
  }
  flush();
  return out;
}

/** Pair a hunk's words into candidate corrections, or none. */
function pairHunk(removed: string[], added: string[]): Correction[] {
  if (removed.length === 0 || added.length === 0) return [];
  if (removed.length > MAX_HUNK_WORDS || added.length > MAX_HUNK_WORDS) {
    return [];
  }
  if (removed.length === added.length) {
    return removed.map((from, k) => ({
      from: cleanToken(from),
      to: cleanToken(added[k]),
    }));
  }
  // Merge ("kube control" → "kubectl") or split ("Popo" → "Po Po").
  if (removed.length === 1 || added.length === 1) {
    return [
      {
        from: removed.map(cleanToken).join(" "),
        to: added.map(cleanToken).join(" "),
      },
    ];
  }
  return [];
}

/** Does this pair look like a mis-heard word rather than an edit? */
export function isVocabularyCorrection({ from, to }: Correction): boolean {
  if (!to || !from) return false;
  if (!/^\p{L}/u.test(to)) return false;
  const toCompact = to.replace(/\s+/g, "").toLowerCase();
  const fromCompact = from.replace(/\s+/g, "").toLowerCase();
  if (toCompact.length < 3 || fromCompact.length < 2) return false;
  // Case-only or spacing-only. Not a vocabulary problem.
  if (toCompact === fromCompact && !/\s/.test(to) && !/\s/.test(from)) {
    return false;
  }
  if (toCompact === fromCompact) {
    // "pop o" → "PoPo" or "Popo" → "Po Po": a real join/split. Keep it,
    // but only when the corrected form differs beyond case.
    if (to.replace(/\s+/g, "") === from.replace(/\s+/g, "")) return false;
  }
  if (!to.includes(" ") && COMMON_WORDS.has(toCompact)) return false;
  return similarity(fromCompact, toCompact) >= MIN_SIMILARITY;
}

/**
 * Every likely vocabulary correction between `before` and `after`,
 * deduplicated by the corrected spelling (case-insensitive).
 */
export function findCorrections(before: string, after: string): Correction[] {
  const a = tokenize(before);
  const b = tokenize(after);
  if (a.length === 0 || b.length === 0) return [];
  if (a.length > MAX_TOKENS || b.length > MAX_TOKENS) return [];

  const seen = new Set<string>();
  const out: Correction[] = [];
  for (const { removed, added } of hunks(a, b)) {
    for (const pair of pairHunk(removed, added)) {
      if (!isVocabularyCorrection(pair)) continue;
      const key = pair.to.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(pair);
    }
  }
  return out;
}
