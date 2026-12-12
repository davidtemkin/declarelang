// A tree: 20 folders × 20 subfolders × 10 files; every folder starts closed.
export function tree() {
  let id = 0;
  return Array.from({ length: 20 }, (_, a) => ({ id: ++id, name: `Folder ${a + 1}`, open: false,
    children: Array.from({ length: 20 }, (_, b) => ({ id: ++id, name: `Sub ${a + 1}.${b + 1}`, open: false,
      children: Array.from({ length: 10 }, (_, c) => ({ id: ++id, name: `file-${a + 1}-${b + 1}-${c + 1}.txt` })) })) }));
}
