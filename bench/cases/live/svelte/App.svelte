<script>
  import { initial, changes, tone } from "../../../shared/live.js";
  let rows = $state(initial());
  let raf = 0;
  const step = () => { for (const [r, k, v] of changes()) rows[r].c[k] = v; raf = requestAnimationFrame(step); };
  const start = () => { if (!raf) raf = requestAnimationFrame(step); };
  const stop = () => { cancelAnimationFrame(raf); raf = 0; };
</script>
<div class="bar"><button onclick={start}>Start</button><button onclick={stop}>Stop</button></div>
<div class="grid">
  {#each rows as row (row.id)}
    <div class="r"><span style="width:40px">{row.id}</span>{#each row.c as v}<span class={tone(v)}>{v}</span>{/each}</div>
  {/each}
</div>
