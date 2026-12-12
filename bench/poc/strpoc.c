// POC 2: what a string operation costs at the kernel boundary
extern double js_concat(int a, int b);          // a JS built-in the kernel would call
static unsigned char buf[65536];
__attribute__((export_name("buf"))) unsigned char* get_buf(void) { return buf; }
__attribute__((export_name("call_js"))) double call_js(int n) { double s = 0; for (int i = 0; i < n; i++) s += js_concat(i & 1023, (i * 7) & 1023); return s; }
// concat two latin-1 strings in WASM memory: what a WASM-resident string op costs
__attribute__((export_name("concat_wasm"))) int concat_wasm(int a, int alen, int b, int blen, int out) {
  for (int i = 0; i < alen; i++) buf[out + i] = buf[a + i];
  for (int i = 0; i < blen; i++) buf[out + alen + i] = buf[b + i];
  return alen + blen;
}
