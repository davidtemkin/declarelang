<script>
  import Node from "./Node.svelte";
  import { tree } from "../../../shared/tree.js";
  let t = $state(tree());
  const setAll = (open) => { for (const f of t) { f.open = open; for (const s of f.children) s.open = open; } };
</script>
<div class="bar"><button onclick={() => setAll(true)}>Expand all</button><button onclick={() => setAll(false)}>Collapse all</button></div>
{#each t as n (n.id)}<Node {n} depth={0} />{/each}
