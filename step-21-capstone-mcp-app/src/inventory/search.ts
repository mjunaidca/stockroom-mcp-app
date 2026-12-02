// Step 21: what a person's words mean when they look for a product (pure,
// no database). Found on production: "half inch pex elbow" found nothing,
// though the catalogue has 'PEX elbow 1/2"' and the tool's own description
// uses those words. People at a parts counter say sizes in words and in
// plurals, in any order, with filler around them ("how many ... do we have").
//
// searchTerms() turns the words into terms; a product matches when EVERY term
// matches its name or SKU, and a term matches when ANY of its spellings is in
// the text. So:
//   "How many half inch PEX elbows"  -> [pex] [elbow] [1/2 | half inch | half-inch]
//   'PEX elbow 1/2"'                 -> matches all three
// Sizes become the fraction ("half inch", "1/2 in", "½" -> 1/2); plurals lose
// their s; filler words are dropped. Every remaining word must still match,
// so "half inch copper elbow" doesn't find the PEX one.

export type SearchTerm = string[];

const UNICODE_FRACTIONS: Record<string, string> = { "½": "1/2", "¼": "1/4", "¾": "3/4", "⅜": "3/8", "⅛": "1/8", "⅝": "5/8", "⅞": "7/8" };

// Sizes said in words, longest first so "three quarter" wins over "quarter".
const WORD_SIZES: [RegExp, string][] = [
  [/\bthree[\s-]+quarters?\b/g, "3/4"],
  [/\bthree[\s-]+eighths?\b/g, "3/8"],
  [/\bfive[\s-]+eighths?\b/g, "5/8"],
  [/\bone[\s-]+eighth\b/g, "1/8"],
  [/\b(?:one[\s-]+)?half\b/g, "1/2"],
  [/\b(?:one[\s-]+)?quarter\b/g, "1/4"],
];

// How a size may be written in a product's name or a person's words.
const SIZE_WORDS: Record<string, string[]> = { "1/2": ["half inch", "half-inch"], "1/4": ["quarter inch", "quarter-inch"], "3/4": ["three quarter", "three-quarter"] };

// Words that say nothing about which product: questions, counting, stock.
const FILLER = new Set(
  "a an the of and or for to in on at is are am be do does did we us our you your i me my it its this that these those there here any some how many much what which where when who got have has had need want show find check tell give please left stock stocked inventory on-hand hand available carry carried sell sold item items product products part parts".split(
    " ",
  ),
);

// "elbows" -> "elbow", "boxes" -> "box", "valves" -> "valve"; short words and
// "...ss" stay as they are.
export function singular(word: string): string {
  if (word.length <= 3 || /\d/.test(word) || word.endsWith("ss")) return word;
  if (/(?:s|x|z|ch|sh)es$/.test(word)) return word.slice(0, -2);
  if (word.endsWith("ies") && word.length > 4) return `${word.slice(0, -3)}y`;
  if (word.endsWith("s")) return word.slice(0, -1);
  return word;
}

export function searchTerms(query: string): SearchTerm[] {
  let text = query.toLowerCase();
  for (const [u, f] of Object.entries(UNICODE_FRACTIONS)) text = text.replaceAll(u, ` ${f} `);
  for (const [pattern, f] of WORD_SIZES) text = text.replace(pattern, ` ${f} `);
  // "1/2 inch", "1/2in", '1/2"', "1/2-inch": the size alone.
  text = text.replace(/(\d+\/\d+)\s*(?:-\s*)?(?:inches|inch|in\b|")/g, " $1 ");
  // A lone "inch" or "inches" (as in "half inch" after the size was taken).
  text = text.replace(/\b(?:inches|inch)\b/g, " ");
  const terms: SearchTerm[] = [];
  const seen = new Set<string>();
  for (const raw of text.split(/[^\p{L}\p{N}./-]+/u)) {
    const word = raw.replace(/^[.\-/]+|[.\-/]+$/g, "");
    if (!word || FILLER.has(word) || seen.has(word)) continue;
    seen.add(word);
    if (/^\d+\/\d+$/.test(word)) terms.push([word, ...(SIZE_WORDS[word] ?? [])]);
    else terms.push([singular(word)]);
    if (terms.length === 8) break;
  }
  return terms;
}

// Does this product match (the same rule the SQL in catalog.ts applies)?
// For tests, and for anyone reading the rule in one place.
export function matches(terms: SearchTerm[], product: { sku: string; name: string }): boolean {
  const name = product.name.toLowerCase();
  const sku = product.sku.toLowerCase();
  return terms.length > 0 && terms.every((spellings) => spellings.some((s) => name.includes(s) || sku.includes(s)));
}
