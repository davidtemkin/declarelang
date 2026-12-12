<script>
  import { buildData } from "../../../shared/data.js";
  let data = $state.raw([]);
  let selected = $state(0);
  const run = () => { data = buildData(1000); selected = 0; };
  const runLots = () => { data = buildData(10000); selected = 0; };
  const add = () => { data = [...data, ...buildData(1000)]; };
  const update = () => { const d = data.slice(); for (let i = 0; i < d.length; i += 10) d[i] = { id: d[i].id, label: d[i].label + " !!!" }; data = d; };
  const clear = () => { data = []; selected = 0; };
  const swapRows = () => { if (data.length > 998) { const d = data.slice(); const t = d[1]; d[1] = d[998]; d[998] = t; data = d; } };
  const remove = (id) => { data = data.filter((r) => r.id !== id); };
</script>
<div class="bar">
  <button onclick={run}>Create 1,000 rows</button>
  <button onclick={runLots}>Create 10,000 rows</button>
  <button onclick={add}>Append 1,000 rows</button>
  <button onclick={update}>Update every 10th row</button>
  <button onclick={clear}>Clear</button>
  <button onclick={swapRows}>Swap Rows</button>
</div>
<div>
  {#each data as row (row.id)}
    <div class={selected === row.id ? "row danger" : "row"}>
      <span class="id">{row.id}</span>
      <span class="label" onclick={() => (selected = row.id)}>{row.label}</span>
      <span class="remove" onclick={() => remove(row.id)}>×</span>
    </div>
  {/each}
</div>
