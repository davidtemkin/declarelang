<script>
  import Node from "./Node.svelte";
  let { n, depth } = $props();
</script>
<div class="n" style="padding-left:{8 + depth * 18}px" onclick={() => { if (n.children) n.open = !n.open; }}>{n.children ? (n.open ? "▾ " : "▸ ") : ""}{n.name}</div>
{#if n.children && n.open}{#each n.children as c (c.id)}<Node n={c} depth={depth + 1} />{/each}{/if}
