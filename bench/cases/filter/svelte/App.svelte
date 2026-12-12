<script>
  import { people, matches } from "../../../shared/people.js";
  const all = people(5000);
  let query = $state(""), byAmount = $state(false);
  const shown = $derived.by(() => { const q = query.trim().toLowerCase(); const l = all.filter((p) => matches(p, q)); return byAmount ? l.toSorted((a, b) => a.amount - b.amount) : l; });
</script>
<div class="bar"><input placeholder="Filter" bind:value={query} /><button onclick={() => (byAmount = !byAmount)}>Sort by amount</button><span>{shown.length} shown</span></div>
<div>{#each shown as p (p.id)}<div class="p"><span class="n">{p.name}</span><span class="e">{p.email}</span><span class="c">{p.city}</span><span class="a">{p.amount.toFixed(2)}</span></div>{/each}</div>
