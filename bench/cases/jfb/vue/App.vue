<script setup>
import { shallowRef, ref } from "vue";
import { buildData } from "../../../shared/data.js";
const data = shallowRef([]), selected = ref(0);
const run = () => { data.value = buildData(1000); selected.value = 0; };
const runLots = () => { data.value = buildData(10000); selected.value = 0; };
const add = () => { data.value = [...data.value, ...buildData(1000)]; };
const update = () => { const d = data.value.slice(); for (let i = 0; i < d.length; i += 10) d[i] = { id: d[i].id, label: d[i].label + " !!!" }; data.value = d; };
const clear = () => { data.value = []; selected.value = 0; };
const swapRows = () => { const d = data.value.slice(); if (d.length > 998) { const t = d[1]; d[1] = d[998]; d[998] = t; data.value = d; } };
const remove = (id) => { data.value = data.value.filter((r) => r.id !== id); };
</script>
<template>
  <div class="bar">
    <button @click="run">Create 1,000 rows</button>
    <button @click="runLots">Create 10,000 rows</button>
    <button @click="add">Append 1,000 rows</button>
    <button @click="update">Update every 10th row</button>
    <button @click="clear">Clear</button>
    <button @click="swapRows">Swap Rows</button>
  </div>
  <div>
    <div v-for="row of data" :key="row.id" :class="selected === row.id ? 'row danger' : 'row'" v-memo="[row.label, row.id === selected]">
      <span class="id">{{ row.id }}</span>
      <span class="label" @click="selected = row.id">{{ row.label }}</span>
      <span class="remove" @click="remove(row.id)">×</span>
    </div>
  </div>
</template>
