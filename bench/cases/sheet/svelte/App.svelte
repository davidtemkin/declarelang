<script>
  import { inputs, compute } from "../../../shared/sheet.js";
  let inp = $state.raw(inputs());
  const g = $derived(compute(inp));
  const bump = () => { inp = { ...inp, top: [(inp.top[0] + 1) % 1000, ...inp.top.slice(1)] }; };
</script>
<div class="bar"><button onclick={bump}>Bump</button></div>
{#each g as row, r (r)}<div class="sr">{#each row as v, c (c)}<span>{v}</span>{/each}</div>{/each}
