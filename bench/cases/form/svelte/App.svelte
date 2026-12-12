<script>
  import { FIELDS, blank } from "../../../shared/form.js";
  let values = $state(blank());
  const filled = $derived(Object.values(values).filter((v) => v !== "").length);
</script>
<div style="padding:8px">{filled} of 200 filled</div>
{#each FIELDS as f (f.key)}<div class="f"><label>{f.label}</label><input aria-label={f.label} bind:value={values[f.key]} /></div>{/each}
