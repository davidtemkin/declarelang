// People records for the filter case: seeded, identical for every framework.
const FIRST = ["ada", "grace", "alan", "edsger", "barbara", "donald", "ken", "dennis", "linus", "guido", "bjarne", "james", "anders", "brendan", "larry", "margaret", "frances", "radia", "sophie", "tim"];
const LAST = ["lovelace", "hopper", "turing", "dijkstra", "liskov", "knuth", "thompson", "ritchie", "torvalds", "rossum", "stroustrup", "gosling", "hejlsberg", "eich", "wall", "hamilton", "allen", "perlman", "wilson", "lee"];
const CITY = ["Oslo", "Lima", "Kyoto", "Austin", "Lagos", "Perth", "Quito", "Riga", "Turin", "Hanoi", "Dakar", "Leeds"];
let seed = 11;
const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
export function people(n = 5000) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const f = FIRST[rnd(FIRST.length)], l = LAST[rnd(LAST.length)];
    out.push({ id: i + 1, name: `${f} ${l}`, email: `${f}.${l}${rnd(1000)}@example.com`, city: CITY[rnd(CITY.length)], amount: rnd(100000) / 100 });
  }
  return out;
}
export const matches = (p, q) => q === "" || p.name.includes(q) || p.email.includes(q);
