/* kernel.c — the settle, as data over an arena. See declare_kernel.h and
 * docs/system-design/kernel.md. Freestanding C11: no libc, no allocation
 * after kernel_load. The semantics are the runtime's reactive.ts /
 * attributes.ts, kept line for line where they matter:
 *   · a write updates now, dependents recompute at the settle, once each
 *   · by HEIGHT: a rule after every rule that writes what it reads; a loop's rules
 *     share a height and run in the order they were woken; phase 0 before 1
 *   · the equality gate is ==, so a NaN write always propagates (as ===)
 *   · one owner per slot; a yielding owner is displaced, another is an error
 *   · CYCLE_LIMIT runs of one rule in one settle is a cycle
 *   · the close: afterSettle steps, then change events; each loops back */
#include "declare_kernel.h"

#define NONE 0xffffffffu
#define CODE_EXACT 64     /* a block up to this many words is reused by its exact length, unrounded */
#define CODE_SLOTS (CODE_EXACT + 1 + 32)   /* free lists: one per exact length, then one per power of two above */
#define CONST_SEEN 64     /* a rule's distinct constants tracked when its storage is given back */

/* ── the host, both ways ────────────────────────────────────────────────────
 * Natively the callbacks are the function pointers in dk_host. Under
 * WebAssembly a C function pointer cannot name a JS function, so the same
 * five calls are IMPORTS (module "host") and dk_host is ignored. */
#ifdef __wasm__
#define IMPORT(name) __attribute__((import_module("host"), import_name(name)))
/* no libm in a freestanding wasm module: the host's Math.* (reached only off
 * the identity fast path — a rotated or skewed view) */
IMPORT("sin") double dk_sin(double);
IMPORT("cos") double dk_cos(double);
IMPORT("tan") double dk_tan(double);
IMPORT("body")         double host_body(uint32_t rule, uint32_t elem, int32_t target);
IMPORT("after_steps")  int    host_after_steps(void);
IMPORT("fire_changes") int    host_fire_changes(void);
IMPORT("end_chain")    void   host_end_chain(void);
IMPORT("error")        void   host_error(int code, uint32_t rule);
IMPORT("schedule")     void   host_schedule(void);
IMPORT("decline")      void   host_decline(uint32_t rule);
IMPORT("reserve")      void   host_reserve(uint32_t nodes);
#define CALL_BODY(k, r, e, t)   host_body((r), (e), (t))
#define CALL_AFTER(k)           host_after_steps()
#define CALL_CHANGES(k)         host_fire_changes()
#define CALL_END(k)             host_end_chain()
#define CALL_ERROR(k, c, r)     host_error((c), (r))
#define CALL_SCHEDULE(k)        host_schedule()
#define CALL_DECLINE(k, r)      host_decline((r))
#define CALL_RESERVE(k, n)      host_reserve((n))
#else
#define CALL_BODY(k, r, e, t)   (k)->host.body((k)->host.ctx, (r), (e), (t))
#define CALL_AFTER(k)           (k)->host.after_steps((k)->host.ctx)
#define CALL_CHANGES(k)         (k)->host.fire_changes((k)->host.ctx)
#define CALL_END(k)             (k)->host.end_chain((k)->host.ctx)
#define CALL_ERROR(k, c, r)     do { if ((k)->host.error) (k)->host.error((k)->host.ctx, (c), (r)); } while (0)
#define CALL_SCHEDULE(k)        do { if ((k)->host.schedule) (k)->host.schedule((k)->host.ctx); } while (0)
#define CALL_DECLINE(k, r)      do { if ((k)->host.decline) (k)->host.decline((k)->host.ctx, (r)); } while (0)
#define CALL_RESERVE(k, n)      do { if ((k)->host.reserve) (k)->host.reserve((k)->host.ctx, (n)); } while (0)
double sin(double); double cos(double); double tan(double);   /* libm, linked by the host */
#define dk_sin sin
#define dk_cos cos
#define dk_tan tan
#endif

/* ── rule state ─────────────────────────────────────────────────────────── */
#define ST_QUEUED     1
#define ST_DEAD       2
#define ST_SUSPENDED  4
#define ST_REWIRE     8
#define ST_UNLANDED  16   /* never run: a JS Constraint subscribes only once it has run */
#define ST_RUNNING   32   /* its body is on the stack: a dispose now frees it when the run ends */
/* ON THE PATH a raise in height is being carried down now (raise_to) */
#define ST_ONSTACK  128

typedef struct { uint32_t base, parent, nslots; } Elem;

typedef struct {
  int32_t  target;
  uint32_t elem;
  uint8_t  kind, flags, state, phase;
  uint32_t edge0, nedge;      /* static edges (image rules) into k->edges */
  uint32_t code0, ncode;      /* EXPR bytecode into k->code */
  uint32_t body;              /* host body id */
  uint32_t stamp, runs;
  uint32_t dyn_head;          /* this rule's dynamic dep nodes (NONE = none) */
  uint32_t serial;            /* the run during which cell_mark == serial means "already tracked" */
  int32_t  owns;              /* the cell this rule OWNS (kernel_own; -1 none), cleared at dispose */
  uint32_t pulled;            /* the pull (pull_gen) that last visited it: one visit per pull */
  uint32_t ranat;             /* run_seq as it last ran */
  uint32_t relinks;           /* counts the times its reads were all given back (unlink_all): a walk of them begins again (pull) */
  /* THE ORDER. Its HEIGHT is above that of every rule writing what it reads; a settle runs the
     lowest first. A LOOP (rules that read, through one another, what they write) is one height, its
     rules on a ring (lnext/lprev) named by its first (`loop`; NONE: in none), its size there. */
  uint32_t height, loop, lnext, lprev, lsize;
  uint32_t qnext, qprev;      /* its place in its height's queue (NONE at either end) */
  uint32_t whead;             /* the first cell it writes (cell_wnext links the rest; NONE: none) */
} Rule;

/* A frame of a raise: the rule (or loop) whose readers are being raised past it, and where in what
   it writes the walk has got to — member m, stage (0 its owned cell next, 1 on it, 2 on its written
   list), cell c, and the reader next: static subscriber si, then dynamic node n. */
/* the heights left free above twice the live rules before they are renumbered (crowded) */
#define DK_HEIGHT_MARGIN 1024
typedef struct { uint32_t r, m, c, si, n, stage, old, cause; } Frame;   /* old: its height before this raise; cause: the rule it was raised past */

/* A dynamic edge: on the cell's subscriber list and on the rule's dep list. */
typedef struct { uint32_t rule, cell, next_cell, prev_cell, next_rule, prev_rule; } Node;

struct dk_kernel {
  dk_host host;
  /* capacities */
  uint32_t cell_cap, rule_cap, elem_cap, node_cap;
  /* counts */
  uint32_t ncells, nrules, nelems, nedges_static, ncode, nconsts;
  uint32_t nstatic;           /* the image's cells: the only ones with static (CSR) subscribers */
  uint32_t node_hw;           /* nodes handed out so far: the free list, then fresh ones */
  /* tables */
  double   *slots;
  uint8_t  *cell_kind;        /* DK_F64 / DK_REF, bit 7 = structural */
  uint8_t  *cell_set;         /* author-set mark */
  int32_t  *cell_owner;       /* rule id or -1 */
  int32_t  *cell_writer;      /* the rule that writes the cell (its target, or what its run wrote), or -1: what a read is ordered after */
  uint32_t *cell_elem;
  uint8_t  *cell_dirty;
  /* NULL: a number cell may hold null (a declared `number | null`). The slot
   * holds 0 and this flag is set; any number written clears it. Arithmetic
   * reads the 0 — JavaScript's own reading of null there — and the operators
   * where null differs from 0 (==, ??, a choice that yields the value) read
   * the flag. */
  uint8_t  *cell_null;
  /* a host body's result was null: the host sets it before returning, and
   * the landing reads and clears it (a null cannot cross a double return) */
  uint8_t  body_null;
  uint32_t *dirty_list; uint32_t ndirty;
  uint32_t *cell_dyn;         /* head node of the cell's dynamic subscribers */
  uint32_t *cell_dyn_tail;    /* … and its tail: subscribers wake in LINK order (the JS core's Set order) */
  uint32_t *cell_mark;        /* dedupe for kernel_track: the serial of the run that last tracked it */
  uint32_t serial;
  uint32_t pull_gen;          /* the current pull: a rule it has visited is not visited again */
  uint32_t pull_depth;        /* host-asked runs in progress: one made inside another's pull shares its visits */
  uint32_t run_seq;           /* counts rule runs (Rule.ranat): has this rule run since? */
  int32_t  running;           /* the rule running now, -1: what a rule made now is made by it */
  uint32_t *cell_wnext, *cell_wprev;   /* the cells each rule writes, as a list per rule (Rule.whead) */
  Frame    *frames; uint32_t nframes;  /* a raise's path (raise_to), at most one frame per rule */
  Elem     *elems;
  Rule     *rules;
  uint32_t *sub_off;          /* CSR: static subscribers per cell (image rules) */
  uint32_t *sub;
  uint32_t *edges;            /* static edge cells, per image rule */
  uint32_t *code;
  double   *consts;
  Node     *nodes; uint32_t node_free, nodes_used;
  /* the scheduler */
  /* THE QUEUE: per phase, a list per height (Rule.qnext/qprev); the lowest height with work runs first */
  uint32_t *bhead[2], *btail[2]; uint32_t qcap, hcap, qlow[2], qhigh[2], qcount[2];   /* qcap: rules + 1, a raise's longest path; hcap: the heights there is room for */
  uint32_t qinit;             /* the heights whose lists have been set empty so far: the rest of hcap is untouched memory */
  uint32_t hmax;              /* the highest height in use (renumber) */
  uint32_t *scratch;          /* hcap + qcap words, for renumber: no allocation */
  uint32_t cell_gen;          /* counts cells freed or cleared: a walk of a rule's reads restarts when one went (pull) */
  uint32_t *fill;
  uint32_t *ring; uint32_t ring_cap; uint32_t ring_count;
  uint32_t *tring; uint32_t tring_cap; uint32_t tring_count;   /* the track ring */
  dk_view_layout vl; int vl_set; uint32_t vl_span; uint32_t dpr_cell;
  uint32_t code_cap, const_cap;            /* arenas (image + runtime) */
  uint8_t  *cell_kdirty; uint32_t *kdirty_list; uint32_t nkdirty;
  uint32_t view_free;
  uint8_t *arena;             /* where the tables' layout begins (the struct heads the first one) */
  uint32_t stamp;
  int32_t  active;
  int      flushing;
  int      pending;
  int      aborted;
  uint32_t cell_free;         /* free-list head over cell_owner: FREE_LINK(next), always < -1 */
  uint32_t rule_free;         /* free-list head over Rule.dyn_head           */
  /* REUSE of the code and constant arenas. What the image loaded is never
   * freed; a runtime rule's bytecode, constants and lists return here when the
   * rule is freed, and the next allocation of the same size takes them back. */
  uint32_t code_image, const_image;          /* the image's part of each arena */
  uint32_t code_free[CODE_SLOTS];            /* per exact length, then per power of two: a freed block's first word links the next */
  uint32_t const_free;                       /* a freed slot holds the next index */
  /* what each free list holds, kept at every push and pop, so what is live is a
   * subtraction (kernel_live) and never a walk */
  uint32_t free_cells, free_rules, free_views, free_code, free_consts;
};

/* A free cell's owner word links the next free cell, and is below -1 for
 * EVERY free cell — the list's last one too — so "is it free" is one test.
 * (Until 2026-10-17 it was -2 - next, so the last cell's word was
 * -2 - NONE = -1, a live unowned cell's: a second free of that cell passed
 * the "already free" guard and closed the list into a cycle.) */
#define FREE_LINK(next) (-3 - (int32_t)(next))     /* NONE → -2 */
#define FREE_NEXT(word) ((uint32_t)(-3 - (word)))   /* -2 → NONE */

/* ── freestanding helpers ───────────────────────────────────────────────── */
static void zero(void *p, uint32_t n) { uint8_t *b = (uint8_t *)p; for (uint32_t i = 0; i < n; i++) b[i] = 0; }
static uint32_t rd32(const uint8_t *p) { return (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24); }
static double rdf64(const uint8_t *p) {
  union { uint64_t u; double d; } u;
  u.u = (uint64_t)rd32(p) | ((uint64_t)rd32(p + 4) << 32);
  return u.d;
}
static uint32_t align8(uint32_t n) { return (n + 7u) & ~7u; }

/* ── the image ──────────────────────────────────────────────────────────── */
typedef struct {
  uint32_t nelems, ncells, nrules, nedges, ncode, nconsts;
  const uint8_t *cells, *elems, *rules, *edges, *code, *consts, *init;
} Image;

static int read_image(const void *image, uint32_t bytes, Image *im) {
  const uint8_t *p = (const uint8_t *)image;
  if (bytes < 32 || rd32(p) != DK_MAGIC || rd32(p + 4) != DK_VERSION) return DK_ERR_IMAGE;
  im->nelems = rd32(p + 8); im->ncells = rd32(p + 12); im->nrules = rd32(p + 16);
  im->nedges = rd32(p + 20); im->ncode = rd32(p + 24); im->nconsts = rd32(p + 28);
  uint32_t o = 32;
  im->cells  = p + o; o += align8(im->ncells);
  im->elems  = p + o; o += align8(12 * im->nelems);
  im->rules  = p + o; o += align8(28 * im->nrules);
  im->edges  = p + o; o += align8(4 * im->nedges);
  im->code   = p + o; o += align8(4 * im->ncode);
  im->consts = p + o; o += align8(8 * im->nconsts);
  im->init   = p + o; o += align8(8 * im->ncells);
  return o <= bytes ? DK_OK : DK_ERR_IMAGE;
}

/* The arena layout, computed once for sizing and once for placing. */
typedef struct { uint32_t off; uint8_t *base; } Bump;
static void *take(Bump *b, uint32_t bytes) {
  void *p = b->base ? b->base + b->off : (void *)0;
  b->off += align8(bytes);
  return p;
}

/* `into` (growth in place): the struct to fill, in place of the one at the arena's head — which is
 * the live kernel's own, and must not be overwritten. */
static uint32_t layout(dk_kernel **out, const Image *im, const dk_caps *caps, uint8_t *base, dk_kernel *into) {
  Bump b = { 0, base };
  uint32_t cells = im->ncells + caps->extra_cells, rules = im->nrules + caps->extra_rules;
  uint32_t elems = im->nelems + caps->extra_elems, nodes = caps->dyn_edges;
  /* A HEIGHT PER RULE AT MOST: a rule is above the rules that write what it reads, so the longest
     chain is no longer than the rules there are. The queue's lists and a raise's path are reserved
     that long and touched only as far as heights have reached (qinit). */
  uint32_t qcap = rules + 1;
  /* (heights are renumbered before they pass twice the live rules and a margin — crowded — so this
     many are never reached) */
  uint32_t hcap = 2 * rules + DK_HEIGHT_MARGIN + 2;
  dk_kernel *k = (dk_kernel *)take(&b, sizeof(dk_kernel));
  double   *slots = (double *)take(&b, 8 * cells);
  uint8_t  *kind = (uint8_t *)take(&b, cells), *set = (uint8_t *)take(&b, cells), *dirty = (uint8_t *)take(&b, cells);
  uint8_t  *cnull = (uint8_t *)take(&b, cells);
  int32_t  *owner = (int32_t *)take(&b, 4 * cells);
  uint32_t *celem = (uint32_t *)take(&b, 4 * cells), *dlist = (uint32_t *)take(&b, 4 * cells), *cdyn = (uint32_t *)take(&b, 4 * cells);
  uint32_t *ctail = (uint32_t *)take(&b, 4 * cells), *cmark = (uint32_t *)take(&b, 4 * cells);
  Elem     *el = (Elem *)take(&b, sizeof(Elem) * elems);
  Rule     *ru = (Rule *)take(&b, sizeof(Rule) * rules);
  uint32_t *soff = (uint32_t *)take(&b, 4 * (im->ncells + 1)), *sub = (uint32_t *)take(&b, 4 * im->nedges);
  uint32_t code_cap = im->ncode + caps->code_words, const_cap = im->nconsts + caps->consts;
  uint32_t *edges = (uint32_t *)take(&b, 4 * im->nedges), *code = (uint32_t *)take(&b, 4 * code_cap);
  double   *consts = (double *)take(&b, 8 * const_cap);
  uint8_t  *kdirty = (uint8_t *)take(&b, cells); uint32_t *kdlist = (uint32_t *)take(&b, 4 * cells);
  Node     *nd = (Node *)take(&b, sizeof(Node) * nodes);
  uint32_t *bh0 = (uint32_t *)take(&b, 4 * hcap), *bt0 = (uint32_t *)take(&b, 4 * hcap), *bh1 = (uint32_t *)take(&b, 4 * hcap), *bt1 = (uint32_t *)take(&b, 4 * hcap);
  uint32_t *fill = (uint32_t *)take(&b, 4 * (im->ncells + 1));   /* load-time scratch for the CSR */
  uint32_t ring_cap = caps->ring ? caps->ring : 4096;
  uint32_t *ring = (uint32_t *)take(&b, 4 * ring_cap);
  uint32_t tring_cap = caps->track_ring ? caps->track_ring : 4096;
  uint32_t *tring = (uint32_t *)take(&b, 4 * tring_cap);
  int32_t  *writer = (int32_t *)take(&b, 4 * cells);   /* last but the three below: an in-place grow moves them first */
  uint32_t *wnext = (uint32_t *)take(&b, 4 * cells), *wprev = (uint32_t *)take(&b, 4 * cells);
  Frame    *frames = (Frame *)take(&b, sizeof(Frame) * qcap);
  uint32_t *scratch = (uint32_t *)take(&b, 4 * hcap + 4 * qcap);
  if (base && into) k = into;
  if (base) {
    zero(k, sizeof(dk_kernel));
    k->cell_cap = cells; k->rule_cap = rules; k->elem_cap = elems; k->node_cap = nodes;
    k->slots = slots; k->cell_kind = kind; k->cell_set = set; k->cell_dirty = dirty; k->cell_owner = owner; k->cell_null = cnull;
    k->cell_elem = celem; k->dirty_list = dlist; k->cell_dyn = cdyn; k->cell_dyn_tail = ctail; k->cell_mark = cmark; k->elems = el; k->rules = ru;
    k->sub_off = soff; k->sub = sub; k->edges = edges; k->code = code; k->consts = consts;
    k->nodes = nd; k->bhead[0] = bh0; k->btail[0] = bt0; k->bhead[1] = bh1; k->btail[1] = bt1; k->qcap = qcap; k->hcap = hcap; k->fill = fill;
    k->cell_wnext = wnext; k->cell_wprev = wprev; k->frames = frames; k->scratch = scratch;
    k->ring = ring; k->ring_cap = ring_cap; k->ring_count = 0;
    k->tring = tring; k->tring_cap = tring_cap; k->tring_count = 0;
    k->cell_writer = writer;
    k->code_cap = code_cap; k->const_cap = const_cap; k->cell_kdirty = kdirty; k->kdirty_list = kdlist; k->nkdirty = 0;
    k->vl_set = 0; k->dpr_cell = NONE; k->view_free = NONE; k->arena = base;
    *out = k;
  }
  return b.off;
}

uint32_t kernel_arena_size(const void *image, uint32_t bytes, const dk_caps *caps) {
  Image im; dk_kernel *k = 0;
  if (read_image(image, bytes, &im) != DK_OK) return 0;
  return layout(&k, &im, caps, (uint8_t *)0, (dk_kernel *)0);
}

static uint32_t elem_of(dk_kernel *k, int32_t cell) { return cell < 0 ? NONE : k->cell_elem[cell]; }
static void note_writer(dk_kernel *k, uint32_t cell, int32_t rule);
static void order_above(dk_kernel *k, uint32_t reader, int32_t w);
static int32_t writer_of(const dk_kernel *k, uint32_t cell) { return k->cell_owner[cell] >= 0 ? k->cell_owner[cell] : k->cell_writer[cell]; }

dk_kernel *kernel_load(const void *image, uint32_t bytes, const dk_caps *caps,
                       void *arena, uint32_t arena_bytes, const dk_host *host) {
  Image im; dk_kernel *k = 0;
  if (read_image(image, bytes, &im) != DK_OK) return 0;
  uint32_t need = layout(&k, &im, caps, (uint8_t *)0, (dk_kernel *)0);
  if (need > arena_bytes) return 0;
  layout(&k, &im, caps, (uint8_t *)arena, (dk_kernel *)0);
  if (host) k->host = *host;
  k->ncells = im.ncells; k->nrules = im.nrules; k->nelems = im.nelems;
  k->nedges_static = im.nedges; k->ncode = im.ncode; k->nconsts = im.nconsts;
  k->active = -1; k->cell_free = NONE; k->rule_free = NONE;
  k->running = -1; k->nframes = 0;
  for (int ph = 0; ph < 2; ph++) { k->qcount[ph] = 0; k->qlow[ph] = 0; k->qhigh[ph] = 0; }
  k->qinit = 0; k->hmax = 0; k->cell_gen = 0; k->pull_depth = 0; k->run_seq = 0;
  k->code_image = im.ncode; k->const_image = im.nconsts; k->const_free = NONE;
  for (uint32_t i = 0; i < CODE_SLOTS; i++) k->code_free[i] = NONE;
  k->nstatic = im.ncells; k->node_hw = 0;
  /* ONLY the image's cells are initialized here: runtime cells are set up by
   * kernel_add_cell as they are handed out, so the capacity beyond the image
   * is reserved address space the host never has to touch. */
  for (uint32_t i = 0; i < im.ncells; i++) { k->cell_writer[i] = -1; k->cell_wnext[i] = NONE; k->cell_wprev[i] = NONE; k->cell_owner[i] = -1; k->cell_dyn[i] = NONE; k->cell_dyn_tail[i] = NONE; k->cell_mark[i] = 0; k->cell_set[i] = 0; k->cell_dirty[i] = 0; k->cell_kdirty[i] = 0; k->cell_null[i] = 0; }
  for (uint32_t i = 0; i < im.nelems; i++) {
    const uint8_t *p = im.elems + 12 * i;
    k->elems[i].base = rd32(p); k->elems[i].parent = rd32(p + 4); k->elems[i].nslots = rd32(p + 8);
    for (uint32_t s = 0; s < k->elems[i].nslots; s++) k->cell_elem[k->elems[i].base + s] = i;
  }
  for (uint32_t c = 0; c < im.ncells; c++) { k->cell_kind[c] = im.cells[c]; k->slots[c] = rdf64(im.init + 8 * c); }
  for (uint32_t i = 0; i < im.nedges; i++) k->edges[i] = rd32(im.edges + 4 * i);
  for (uint32_t i = 0; i < im.ncode; i++) k->code[i] = rd32(im.code + 4 * i);
  for (uint32_t i = 0; i < im.nconsts; i++) k->consts[i] = rdf64(im.consts + 8 * i);
  /* rules, and the CSR of static subscribers (counting sort by cell) */
  for (uint32_t c = 0; c <= im.ncells; c++) k->sub_off[c] = 0;
  for (uint32_t i = 0; i < im.nrules; i++) {
    const uint8_t *p = im.rules + 28 * i; Rule *r = &k->rules[i];
    r->target = (int32_t)rd32(p); r->kind = p[4]; r->flags = p[5]; r->state = ST_UNLANDED;
    r->height = 0; r->loop = NONE; r->lnext = r->lprev = NONE; r->lsize = 0; r->qnext = r->qprev = NONE; r->whead = NONE;
    r->phase = (r->flags & DK_PHASE1) ? 1 : 0;
    r->edge0 = rd32(p + 8); r->nedge = rd32(p + 12); r->code0 = rd32(p + 16); r->ncode = rd32(p + 20); r->body = rd32(p + 24);
    r->stamp = 0; r->runs = 0; r->dyn_head = NONE; r->serial = 0; r->owns = -1; r->pulled = 0; r->ranat = 0;
    r->elem = elem_of(k, r->target);
    if (r->target >= (int32_t)k->ncells || r->edge0 + r->nedge > im.nedges || r->code0 + r->ncode > im.ncode) return 0;
    for (uint32_t e = 0; e < r->nedge; e++) { uint32_t c = k->edges[r->edge0 + e]; if (c >= k->ncells) return 0; k->sub_off[c + 1]++; }
  }
  for (uint32_t c = 0; c < im.ncells; c++) k->sub_off[c + 1] += k->sub_off[c];
  {
    uint32_t *fill = k->fill;
    for (uint32_t c = 0; c < im.ncells; c++) fill[c] = k->sub_off[c];
    for (uint32_t i = 0; i < im.nrules; i++) {
      Rule *r = &k->rules[i];
      for (uint32_t e = 0; e < r->nedge; e++) k->sub[fill[k->edges[r->edge0 + e]]++] = i;
    }
  }
  k->node_free = NONE;   /* nodes come from the high-water mark until one is freed */
  /* the image's order: each rule's target written by it, each above the writers of what it reads */
  for (uint32_t i = 0; i < im.nrules; i++) if (k->rules[i].target >= 0) note_writer(k, (uint32_t)k->rules[i].target, (int32_t)i);
  for (uint32_t i = 0; i < im.nrules; i++)
    for (uint32_t e = 0; e < k->rules[i].nedge; e++) order_above(k, i, writer_of(k, k->edges[k->rules[i].edge0 + e]));
  return k;
}

/* ── growth: the same kernel in a larger arena ──────────────────────────── */
/* (one memory.copy in WebAssembly, built with bulk memory; the platform's memcpy natively — a byte
   loop here moved a long list's tables a byte at a time, most of the time it took to build) */
static void copy(void *to, const void *from, uint32_t n) { __builtin_memcpy(to, from, n); }
static void move(void *to, const void *from, uint32_t n) { if (to != from && n) __builtin_memmove(to, from, n); }

dk_kernel *kernel_grow(dk_kernel *k, const void *image, uint32_t bytes, const dk_caps *caps,
                       void *arena, uint32_t arena_bytes) {
  Image im; dk_kernel *n = 0;
  if (read_image(image, bytes, &im) != DK_OK) return 0;
  /* the new capacities must hold everything in use */
  if (im.ncells + caps->extra_cells < k->ncells || im.nrules + caps->extra_rules < k->nrules ||
      im.nelems + caps->extra_elems < k->nelems || caps->dyn_edges < k->node_hw ||
      im.ncode + caps->code_words < k->ncode || im.nconsts + caps->consts < k->nconsts) return 0;
  if ((caps->ring ? caps->ring : 4096) < k->ring_count || (caps->track_ring ? caps->track_ring : 4096) < k->tring_count) return 0;
  if (layout(&n, &im, caps, (uint8_t *)0, (dk_kernel *)0) > arena_bytes) return 0;
  /* IN PLACE: the arena is the kernel's own, grown at its end. Every table's new
   * place is at or past its old one (no capacity shrinks), so moving them last
   * to first never overwrites one not yet moved. The queues are rings: each is
   * first turned in place (three reversals) to start at its head. */
  if ((uint8_t *)arena == k->arena) {
    dk_kernel tmp;
    layout(&n, &im, caps, (uint8_t *)arena, &tmp);
    uint32_t c = k->ncells;
    move(n->cell_wprev, k->cell_wprev, 4 * c); move(n->cell_wnext, k->cell_wnext, 4 * c);
    move(n->cell_writer, k->cell_writer, 4 * c);
    move(n->tring, k->tring, 4 * k->tring_count); move(n->ring, k->ring, 4 * k->ring_count);
    move(n->btail[1], k->btail[1], 4 * k->qinit); move(n->bhead[1], k->bhead[1], 4 * k->qinit);
    move(n->btail[0], k->btail[0], 4 * k->qinit); move(n->bhead[0], k->bhead[0], 4 * k->qinit);
    move(n->nodes, k->nodes, sizeof(Node) * k->node_hw);
    move(n->kdirty_list, k->kdirty_list, 4 * k->nkdirty); move(n->cell_kdirty, k->cell_kdirty, c);
    move(n->consts, k->consts, 8 * k->nconsts); move(n->code, k->code, 4 * k->ncode);
    move(n->edges, k->edges, 4 * im.nedges); move(n->sub, k->sub, 4 * im.nedges); move(n->sub_off, k->sub_off, 4 * (im.ncells + 1));
    move(n->rules, k->rules, sizeof(Rule) * k->nrules); move(n->elems, k->elems, sizeof(Elem) * k->nelems);
    move(n->cell_mark, k->cell_mark, 4 * c); move(n->cell_dyn_tail, k->cell_dyn_tail, 4 * c); move(n->cell_dyn, k->cell_dyn, 4 * c);
    move(n->dirty_list, k->dirty_list, 4 * k->ndirty); move(n->cell_elem, k->cell_elem, 4 * c); move(n->cell_owner, k->cell_owner, 4 * c);
    move(n->cell_null, k->cell_null, c); move(n->cell_dirty, k->cell_dirty, c); move(n->cell_set, k->cell_set, c); move(n->cell_kind, k->cell_kind, c);
    move(n->slots, k->slots, 8 * c);
  } else {
  layout(&n, &im, caps, (uint8_t *)arena, (dk_kernel *)0);
  /* The kernel itself stays where it is — the host holds its address, and a
   * settle in progress holds it on the stack — and only its tables move: `n`
   * is the new arena's copy of the struct, used here for the new table
   * addresses and capacities, then abandoned. Nothing in the kernel holds a
   * table address across a call to the host, so this may run mid-settle. */
  /* the used part of every table, from k's tables into n's */
  uint32_t c = k->ncells;
  copy(n->slots, k->slots, 8 * c);
  copy(n->cell_kind, k->cell_kind, c); copy(n->cell_set, k->cell_set, c); copy(n->cell_dirty, k->cell_dirty, c); copy(n->cell_kdirty, k->cell_kdirty, c);
  copy(n->cell_null, k->cell_null, c);
  copy(n->cell_owner, k->cell_owner, 4 * c); copy(n->cell_elem, k->cell_elem, 4 * c); copy(n->cell_writer, k->cell_writer, 4 * c);
  copy(n->cell_dyn, k->cell_dyn, 4 * c); copy(n->cell_dyn_tail, k->cell_dyn_tail, 4 * c); copy(n->cell_mark, k->cell_mark, 4 * c);
  copy(n->dirty_list, k->dirty_list, 4 * k->ndirty); copy(n->kdirty_list, k->kdirty_list, 4 * k->nkdirty);
  copy(n->elems, k->elems, sizeof(Elem) * k->nelems);
  copy(n->rules, k->rules, sizeof(Rule) * k->nrules);
  copy(n->sub_off, k->sub_off, 4 * (im.ncells + 1)); copy(n->sub, k->sub, 4 * im.nedges); copy(n->edges, k->edges, 4 * im.nedges);
  copy(n->code, k->code, 4 * k->ncode); copy(n->consts, k->consts, 8 * k->nconsts);
  copy(n->nodes, k->nodes, sizeof(Node) * k->node_hw);
  copy(n->ring, k->ring, 4 * k->ring_count); copy(n->tring, k->tring, 4 * k->tring_count);
  copy(n->cell_wnext, k->cell_wnext, 4 * c); copy(n->cell_wprev, k->cell_wprev, 4 * c);
  for (int ph = 0; ph < 2; ph++) { copy(n->bhead[ph], k->bhead[ph], 4 * k->qinit); copy(n->btail[ph], k->btail[ph], 4 * k->qinit); }
  k->arena = (uint8_t *)arena;
  }
  /* k now points at the new tables, with the new capacities */
  k->cell_cap = n->cell_cap; k->rule_cap = n->rule_cap; k->elem_cap = n->elem_cap; k->node_cap = n->node_cap;
  k->qcap = n->qcap; k->hcap = n->hcap; k->ring_cap = n->ring_cap; k->tring_cap = n->tring_cap;
  k->code_cap = n->code_cap; k->const_cap = n->const_cap;
  k->slots = n->slots; k->cell_kind = n->cell_kind; k->cell_set = n->cell_set; k->cell_dirty = n->cell_dirty; k->cell_null = n->cell_null;
  k->cell_owner = n->cell_owner; k->cell_elem = n->cell_elem; k->dirty_list = n->dirty_list; k->cell_writer = n->cell_writer;
  k->cell_dyn = n->cell_dyn; k->cell_dyn_tail = n->cell_dyn_tail; k->cell_mark = n->cell_mark;
  k->elems = n->elems; k->rules = n->rules; k->sub_off = n->sub_off; k->sub = n->sub; k->edges = n->edges;
  k->code = n->code; k->consts = n->consts; k->nodes = n->nodes;
  k->bhead[0] = n->bhead[0]; k->btail[0] = n->btail[0]; k->bhead[1] = n->bhead[1]; k->btail[1] = n->btail[1];
  k->cell_wnext = n->cell_wnext; k->cell_wprev = n->cell_wprev; k->frames = n->frames; k->scratch = n->scratch;
  k->fill = n->fill; k->ring = n->ring; k->tring = n->tring; k->cell_kdirty = n->cell_kdirty; k->kdirty_list = n->kdirty_list;
  return k;
}

void kernel_usage(dk_kernel *k, uint32_t *out) {
  out[0] = k->ncells; out[1] = k->cell_cap; out[2] = k->nrules; out[3] = k->rule_cap;
  out[4] = k->node_hw; out[5] = k->node_cap; out[6] = k->nelems; out[7] = k->elem_cap;
  out[8] = k->ncode; out[9] = k->code_cap; out[10] = k->nconsts; out[11] = k->const_cap;
}

/* What is live in each table now, beside kernel_usage's high-water marks and
 * capacities: [0] cells, [1] rules, [2] dynamic-edge nodes, [3] views, [4] code
 * words, [5] constants. A runtime cell block the host pools for reuse is live here:
 * the host holds it. */
void kernel_live(dk_kernel *k, uint32_t *out) {
  out[0] = k->ncells - k->free_cells; out[1] = k->nrules - k->free_rules; out[2] = k->nodes_used;
  out[3] = k->nelems - k->free_views; out[4] = k->ncode - k->free_code; out[5] = k->nconsts - k->free_consts;
}

/* What one entry of each table costs in the arena, in bytes, in kernel_live's order
 * (layout() is the reference: a cell's slot and its twelve per-cell columns, a
 * rule's record and its two scheduler-queue entries). */
void kernel_unit_bytes(uint32_t *out) {
  out[0] = 8 + 5 + 4 * 10; out[1] = (uint32_t)sizeof(Rule) + 32 + (uint32_t)sizeof(Frame) + 12;   /* (kernel-js.ts unitBytes) */ out[2] = (uint32_t)sizeof(Node);
  out[3] = (uint32_t)sizeof(Elem); out[4] = 4; out[5] = 8;
}

double *kernel_table(dk_kernel *k) { return k->slots; }
uint8_t *kernel_nulls(dk_kernel *k) { return k->cell_null; }
uint8_t *kernel_body_null(dk_kernel *k) { return &k->body_null; }
uint32_t kernel_cells(dk_kernel *k) { return k->ncells; }
uint32_t kernel_rules(dk_kernel *k) { return k->nrules; }
uint32_t kernel_elems(dk_kernel *k) { return k->nelems; }
uint32_t kernel_cell(dk_kernel *k, uint32_t elem, uint32_t slot) { return k->elems[elem].base + slot; }
int32_t kernel_active(dk_kernel *k) { return k->active; }
int32_t *kernel_active_ptr(dk_kernel *k) { return &k->active; }
/* Work outstanding: a scheduled settle, unflushed writes, or — inside a settle —
 * rules still queued (the table lags the world until they run). */
int kernel_pending(dk_kernel *k) { return k->pending || k->ring_count > 0 || k->qcount[0] > 0 || k->qcount[1] > 0; }
int kernel_is_set(dk_kernel *k, uint32_t cell) { return cell < k->ncells ? k->cell_set[cell] : 0; }
int32_t kernel_owner(dk_kernel *k, uint32_t cell) { return cell < k->ncells ? k->cell_owner[cell] : -1; }
int32_t kernel_writer(dk_kernel *k, uint32_t cell) { return cell < k->ncells ? k->cell_writer[cell] : -1; }
void kernel_set_writer(dk_kernel *k, uint32_t cell, int32_t rule) { if (cell < k->ncells && rule < (int32_t)k->nrules) note_writer(k, cell, rule); }

/* ── dynamic edges ──────────────────────────────────────────────────────── */
static void drain_track(dk_kernel *k);
static int link(dk_kernel *k, uint32_t rule, uint32_t cell) {
  uint32_t n;
  /* a dead rule takes no edges: a freed one's dyn_head is the free list's link */
  if (k->rules[rule].state & ST_DEAD) return DK_OK;
  /* nor does a freed cell take subscribers: a read the track ring recorded before
     the cell was freed, linked after, left a node naming a cell on the free list;
     handed out again, the cell's list was reset under it, and the orphaned node
     corrupted the lists it was still on (a pull that never ended: Venue run 14) */
  if (k->cell_owner[cell] < -1) return DK_OK;
  if (k->node_free != NONE) { n = k->node_free; k->node_free = k->nodes[n].next_rule; }
  else { if (k->node_hw >= k->node_cap) return DK_ERR_FULL; n = k->node_hw++; }
  Node *nd = &k->nodes[n];
  nd->rule = rule; nd->cell = cell;
  nd->next_cell = NONE; nd->prev_cell = k->cell_dyn_tail[cell];
  if (k->cell_dyn[cell] == NONE) k->cell_dyn[cell] = n; else k->nodes[k->cell_dyn_tail[cell]].next_cell = n;
  k->cell_dyn_tail[cell] = n;
  nd->prev_rule = NONE; nd->next_rule = k->rules[rule].dyn_head;
  if (nd->next_rule != NONE) k->nodes[nd->next_rule].prev_rule = n;
  k->rules[rule].dyn_head = n;
  k->nodes_used++;
  order_above(k, rule, writer_of(k, cell));   /* every read orders: a rule runs after what writes what it reads */
  return DK_OK;
}

/* Take a node out of its cell's list: O(1), both directions linked. */
static void unlink_cell(dk_kernel *k, uint32_t n) {
  Node *nd = &k->nodes[n];
  if (nd->prev_cell == NONE) k->cell_dyn[nd->cell] = nd->next_cell; else k->nodes[nd->prev_cell].next_cell = nd->next_cell;
  if (nd->next_cell == NONE) k->cell_dyn_tail[nd->cell] = nd->prev_cell; else k->nodes[nd->next_cell].prev_cell = nd->prev_cell;
}

/* Take a node out of its rule's list: O(1), both directions linked — a cell
   leaving (cleared, freed) costs its own subscribers, never the length of a
   subscribing rule's reads. */
static void unlink_rule(dk_kernel *k, uint32_t n) {
  Node *nd = &k->nodes[n];
  if (nd->prev_rule == NONE) k->rules[nd->rule].dyn_head = nd->next_rule; else k->nodes[nd->prev_rule].next_rule = nd->next_rule;
  if (nd->next_rule != NONE) k->nodes[nd->next_rule].prev_rule = nd->prev_rule;
}

static void unlink_all(dk_kernel *k, uint32_t rule) {
  Rule *r = &k->rules[rule];
  uint32_t n = r->dyn_head;
  while (n != NONE) {
    Node *nd = &k->nodes[n];
    uint32_t next = nd->next_rule;
    unlink_cell(k, n);
    nd->next_rule = k->node_free; k->node_free = n; k->nodes_used--;
    n = next;
  }
  r->dyn_head = NONE;
  r->relinks++;
}

static int track_for(dk_kernel *k, uint32_t rule, uint32_t cell) {
  if (rule >= k->nrules || cell >= k->ncells || (k->rules[rule].state & ST_DEAD)) return DK_OK;
  /* coalesce: a body reading one cell many times links it once — O(1) via
   * the cell's mark (the serial of the run that last linked it) */
  uint32_t serial = k->rules[rule].serial;
  if (k->cell_mark[cell] == serial) return DK_OK;
  /* (marked once it is linked: a link refused for room is asked again after the tables grow, and a
     mark set first would have dropped that read) */
  int e = link(k, rule, cell);
  if (e == DK_OK) k->cell_mark[cell] = serial;
  return e;
}
int kernel_track(dk_kernel *k, uint32_t cell) {
  return k->active < 0 ? DK_OK : track_for(k, (uint32_t)k->active, cell);
}

/* ── the scheduler ──────────────────────────────────────────────────────── */
static void q_push(dk_kernel *k, uint32_t rule) {
  Rule *r = &k->rules[rule];
  uint32_t ph = r->phase, h = r->height;
  /* (a height's lists are set empty the first time any height that far is used) */
  while (k->qinit <= h) { uint32_t i = k->qinit++; k->bhead[0][i] = NONE; k->btail[0][i] = NONE; k->bhead[1][i] = NONE; k->btail[1][i] = NONE; }
  uint32_t t = k->btail[ph][h];
  r->qprev = t; r->qnext = NONE;
  if (t != NONE) k->rules[t].qnext = rule; else k->bhead[ph][h] = rule;
  k->btail[ph][h] = rule;
  if (k->qcount[ph]++ == 0) { k->qlow[ph] = h; k->qhigh[ph] = h; }
  else { if (h < k->qlow[ph]) k->qlow[ph] = h; if (h > k->qhigh[ph]) k->qhigh[ph] = h; }
}
static void q_unlink(dk_kernel *k, uint32_t rule) {
  Rule *r = &k->rules[rule];
  uint32_t ph = r->phase, h = r->height;
  if (r->qprev != NONE) k->rules[r->qprev].qnext = r->qnext; else k->bhead[ph][h] = r->qnext;
  if (r->qnext != NONE) k->rules[r->qnext].qprev = r->qprev; else k->btail[ph][h] = r->qprev;
  r->qnext = r->qprev = NONE;
  k->qcount[ph]--;
}
/* the next rule to run: the lowest height's first, phase 0 before 1 (NONE: none) */
static uint32_t q_pop(dk_kernel *k) {
  for (int ph = 0; ph < 2; ph++) {
    if (k->qcount[ph] == 0) continue;
    while (k->qlow[ph] <= k->qhigh[ph] && k->bhead[ph][k->qlow[ph]] == NONE) k->qlow[ph]++;
    uint32_t r = k->bhead[ph][k->qlow[ph]];
    q_unlink(k, r);
    return r;
  }
  return NONE;
}
static void enqueue(dk_kernel *k, uint32_t rule) {
  q_push(k, rule);
  if (!k->flushing && !k->pending) { k->pending = 1; CALL_SCHEDULE(k); }
}

static void invalidate(dk_kernel *k, uint32_t rule, uint32_t from_cell) {
  Rule *r = &k->rules[rule];
  if (from_cell != NONE && (k->cell_kind[from_cell] & 0x80)) r->state |= ST_REWIRE;
  if (r->state & (ST_QUEUED | ST_DEAD | ST_SUSPENDED | ST_UNLANDED)) return;
  r->state |= ST_QUEUED;
  enqueue(k, rule);
}

/* ── THE ORDER: heights and loops ──────────────────────────────────────────
 * A rule runs after every rule that writes what it reads: its height is above theirs, and a
 * settle runs the lowest first, so a rule never runs on a mix of moved and unmoved inputs. Each
 * read orders (link); a rule's writes name it the cell's writer (note_writer: its target, and what
 * its run writes); a rise in height is carried to what reads it, down the graph (raise_to). A raise
 * that comes back to a rule on its own path has found a LOOP — rules that read, through one another,
 * what they write — and they become one: one height, run in the order they were woken, as each pass
 * of an estimate-then-correct needs (a layout and the text that wraps in it; a list that writes
 * its rows' records and reads their heights). */
static int same_loop(const dk_kernel *k, uint32_t a, uint32_t b) { return k->rules[a].loop != NONE && k->rules[a].loop == k->rules[b].loop; }
/* (the two kernels renumber at the same moments, by this one test on what both hold alike: where a
   later rule lands among the heights depends on when they were last renumbered) */
static int crowded(dk_kernel *k) { return k->hmax + 1 >= 2 * (k->nrules - k->free_rules) + DK_HEIGHT_MARGIN; }
/* HEIGHTS ARE AN ORDER, NOT A COUNT: only which is lower matters. They rise as the graph is learned
   and nothing lowers them one by one, so a long session's would drift up without end; when they run
   out of the queue's room, or stand far above the rules there are, they are RENUMBERED — the heights
   in use become 0, 1, 2 … in the same order, the queue kept as it was. No order is ever lost. */
static void renumber(dk_kernel *k) {
  uint32_t *below = k->scratch, *held = k->scratch + k->hcap, nheld = 0;
  /* the queue, taken out in its order (phase 0's, then phase 1's) */
  for (int ph = 0; ph < 2; ph++)
    for (uint32_t h = k->qlow[ph]; k->qcount[ph] > 0 && h <= k->qhigh[ph]; h++)
      while (k->bhead[ph][h] != NONE) { uint32_t r = k->bhead[ph][h]; q_unlink(k, r); held[nheld++] = r; }
  /* below[h]: how many heights in use are under h — a height's new number, and for a height no rule
     has now (one a raise remembers a rule had), its place among those that are */
  uint32_t top = k->hmax;
  for (uint32_t h = 0; h <= top; h++) below[h] = 0;
  for (uint32_t i = 0; i < k->nrules; i++) if (!(k->rules[i].state & ST_DEAD) && k->rules[i].height <= top) below[k->rules[i].height] = 1;
  /* (a height a raise remembers keeps a place of its own, so the order among those and the heights
     in use is the same after as before — and the loop a raise closes lands where it would have) */
  for (uint32_t i = 0; i < k->nframes; i++) if (k->frames[i].old <= top) below[k->frames[i].old] = 1;
  uint32_t n = 0;
  for (uint32_t h = 0; h <= top; h++) { uint32_t used = below[h]; below[h] = n; n += used; }
  for (uint32_t i = 0; i < k->nrules; i++) if (!(k->rules[i].state & ST_DEAD) && k->rules[i].height <= top) k->rules[i].height = below[k->rules[i].height];
  for (uint32_t i = 0; i < k->nframes; i++) k->frames[i].old = k->frames[i].old <= top ? below[k->frames[i].old] : n;
  k->hmax = n > 0 ? n - 1 : 0;
  for (uint32_t i = 0; i < nheld; i++) q_push(k, held[i]);
}
static void set_height(dk_kernel *k, uint32_t r, uint32_t h) {
  if (h >= k->hcap) h = k->hcap - 1;   /* (never: renumbered before a height could reach it — crowded) */
  if (h > k->hmax) k->hmax = h;
  uint32_t x = r;
  do {
    Rule *rx = &k->rules[x];
    uint32_t next = rx->loop == NONE ? r : rx->lnext;
    if (rx->height != h) {
      int q = (rx->state & ST_QUEUED) != 0;
      if (q) q_unlink(k, x);
      rx->height = h;
      if (q) q_push(k, x);
    }
    x = next;
  } while (x != r);
}
static void loop_alone(dk_kernel *k, uint32_t a) {
  Rule *r = &k->rules[a];
  if (r->loop == NONE) { r->loop = a; r->lnext = a; r->lprev = a; r->lsize = 1; }
}
static void join_loops(dk_kernel *k, uint32_t a, uint32_t b) {
  if (a == b || same_loop(k, a, b)) return;
  loop_alone(k, a); loop_alone(k, b);
  uint32_t ra = k->rules[a].loop, rb = k->rules[b].loop;
  uint32_t big = k->rules[ra].lsize >= k->rules[rb].lsize ? ra : rb, small = big == ra ? rb : ra;
  uint32_t x = small;
  do { k->rules[x].loop = big; x = k->rules[x].lnext; } while (x != small);
  uint32_t big_last = k->rules[big].lprev, small_last = k->rules[small].lprev;
  k->rules[big_last].lnext = small; k->rules[small].lprev = big_last;
  k->rules[small_last].lnext = big; k->rules[big].lprev = small_last;
  k->rules[big].lsize += k->rules[small].lsize;
}
static void leave_loop(dk_kernel *k, uint32_t r) {
  Rule *rr = &k->rules[r];
  if (rr->loop == NONE) return;
  uint32_t first = rr->loop, nx = rr->lnext, pv = rr->lprev, size = k->rules[first].lsize - 1;
  rr->loop = NONE;
  if (nx == r) return;
  k->rules[pv].lnext = nx; k->rules[nx].lprev = pv;
  if (first == r) { uint32_t x = nx; do { k->rules[x].loop = nx; x = k->rules[x].lnext; } while (x != nx); k->rules[nx].lsize = size; }
  else k->rules[first].lsize = size;
}
static void frame_cell(dk_kernel *k, Frame *f, uint32_t c) {
  if (c == NONE || c >= k->ncells) { f->c = NONE; f->si = 0; f->n = NONE; return; }
  f->c = c; f->si = c < k->nstatic ? k->sub_off[c] : 0; f->n = k->cell_dyn[c];
}
/* the next rule reading what the frame's rule (or loop) writes; NONE: no more */
static uint32_t frame_next(dk_kernel *k, Frame *f) {
  for (;;) {
    if (f->c != NONE) {
      uint32_t c = f->c;
      if (c < k->nstatic && f->si < k->sub_off[c + 1]) return k->sub[f->si++];
      if (f->n != NONE) { uint32_t n = f->n; f->n = k->nodes[n].next_cell; return k->nodes[n].rule; }
      if (f->stage == 2) frame_cell(k, f, k->cell_wnext[c]);
      else { f->stage = 2; frame_cell(k, f, k->rules[f->m].whead); }
      continue;
    }
    if (f->stage == 0) {
      int32_t ow = k->rules[f->m].owns;
      f->stage = 1;
      if (ow >= 0 && (uint32_t)ow < k->ncells && k->cell_writer[ow] != (int32_t)f->m) { frame_cell(k, f, (uint32_t)ow); continue; }
    }
    if (f->stage == 1) { f->stage = 2; frame_cell(k, f, k->rules[f->m].whead); continue; }
    if (k->rules[f->m].loop == NONE) return NONE;
    f->m = k->rules[f->m].lnext;
    if (f->m == f->r) return NONE;
    f->stage = 0;
  }
}
static void mark_loop(dk_kernel *k, uint32_t r, int on) {
  uint32_t x = r;
  do {
    if (on) k->rules[x].state |= ST_ONSTACK; else k->rules[x].state &= (uint8_t)~ST_ONSTACK;
    x = k->rules[x].loop == NONE ? r : k->rules[x].lnext;
  } while (x != r);
}
static void push_frame(dk_kernel *k, uint32_t r, uint32_t old, uint32_t cause) {
  Frame *f = &k->frames[k->nframes++];
  f->r = r; f->m = r; f->c = NONE; f->si = 0; f->n = NONE; f->stage = 0; f->old = old; f->cause = cause;
  mark_loop(k, r, 1);
}
static void pop_frame(dk_kernel *k) { mark_loop(k, k->frames[--k->nframes].r, 0); }
/* `y` is to be above `w`, which writes what it reads. */
static void raise_to(dk_kernel *k, uint32_t y, uint32_t w) {
  if (k->nframes != 0) return;   /* (never begun inside another: a raise calls nothing that links) */
  if (crowded(k)) renumber(k);
  uint32_t need = k->rules[w].height + 1;
  if (k->rules[y].height >= need) return;
  uint32_t was = k->rules[y].height;
  set_height(k, y, need);
  push_frame(k, y, was, w);
  while (k->nframes > 0) {
    Frame *f = &k->frames[k->nframes - 1];
    uint32_t z = frame_next(k, f), x = f->r;
    if (z == NONE) { pop_frame(k); continue; }
    if (z >= k->nrules || (k->rules[z].state & ST_DEAD) || z == x || same_loop(k, z, x)) continue;
    if (crowded(k)) renumber(k);
    uint32_t h = k->rules[x].height + 1;
    if (k->rules[z].height >= h) continue;
    if (k->rules[z].state & ST_ONSTACK) {
      /* A LOOP: the path from z's frame to here is one. ITS HEIGHT IS WHAT FEEDS IT FROM OUTSIDE:
         each rule on the path goes back to the height it had before this raise — it was lifted only
         past another rule of the loop — except the first, when what lifted it stays outside. (At the
         highest height on the path instead, every row built into a loop with a long-lived rule
         raised that loop a step, for good.) */
      uint32_t j = k->nframes - 1;
      while (j > 0 && !(k->frames[j].r == z || same_loop(k, k->frames[j].r, z))) j--;
      uint32_t last = k->nframes, first_now = k->rules[k->frames[j].r].height, first_old = k->frames[j].old, cause = k->frames[j].cause;
      uint32_t top = 0;
      for (uint32_t i = j + 1; i < last; i++) if (k->frames[i].old > top) top = k->frames[i].old;
      while (k->nframes > j) pop_frame(k);
      for (uint32_t i = j; i < last; i++) join_loops(k, z, k->frames[i].r);   /* (popped: their r still there) */
      int inside = cause != NONE && cause < k->nrules && (cause == z || same_loop(k, cause, z));
      uint32_t lead = inside ? first_old : first_now;
      if (lead > top) top = lead;
      set_height(k, z, top);
      push_frame(k, z, top, inside ? NONE : cause);
      continue;
    }
    uint32_t zwas = k->rules[z].height;
    set_height(k, z, h);
    if (k->nframes < k->qcap) push_frame(k, z, zwas, x);   /* (always: a path is no longer than the rules there are) */
  }
}
/* `reader` reads what `w` writes: it runs after `w` */
static void order_above(dk_kernel *k, uint32_t reader, int32_t w) {
  if (w < 0 || (uint32_t)w >= k->nrules || (uint32_t)w == reader || reader >= k->nrules) return;
  if ((k->rules[w].state & ST_DEAD) || same_loop(k, reader, (uint32_t)w)) return;
  if (k->rules[reader].height > k->rules[w].height) return;
  raise_to(k, reader, (uint32_t)w);
}
/* `cell` is written by no rule now */
static void drop_writer(dk_kernel *k, uint32_t cell) {
  int32_t w = k->cell_writer[cell];
  if (w < 0) return;
  uint32_t nx = k->cell_wnext[cell], pv = k->cell_wprev[cell];
  if (pv != NONE) k->cell_wnext[pv] = nx; else if (k->rules[w].whead == cell) k->rules[w].whead = nx;
  if (nx != NONE) k->cell_wprev[nx] = pv;
  k->cell_wnext[cell] = NONE; k->cell_wprev[cell] = NONE;
  k->cell_writer[cell] = -1;
}
/* `rule` writes `cell` (its target, or what its run wrote): what reads it runs after it */
static void note_writer(dk_kernel *k, uint32_t cell, int32_t rule) {
  if (cell >= k->ncells || k->cell_writer[cell] == rule) return;
  drop_writer(k, cell);
  if (rule < 0 || (uint32_t)rule >= k->nrules) return;
  k->cell_writer[cell] = rule;
  Rule *r = &k->rules[rule];
  k->cell_wprev[cell] = NONE; k->cell_wnext[cell] = r->whead;
  if (r->whead != NONE) k->cell_wprev[r->whead] = cell;
  r->whead = cell;
  if (cell < k->nstatic) for (uint32_t i = k->sub_off[cell]; i < k->sub_off[cell + 1]; i++) order_above(k, k->sub[i], rule);
  for (uint32_t n = k->cell_dyn[cell]; n != NONE; n = k->nodes[n].next_cell) order_above(k, k->nodes[n].rule, rule);
}

void kernel_invalidate(dk_kernel *k, uint32_t rule) { drain_track(k); if (rule < k->nrules) invalidate(k, rule, NONE); }

static void wake(dk_kernel *k, uint32_t cell) {
  if (cell < k->ncells) {
    if (cell < k->nstatic)
      for (uint32_t i = k->sub_off[cell]; i < k->sub_off[cell + 1]; i++) invalidate(k, k->sub[i], cell);
    for (uint32_t n = k->cell_dyn[cell]; n != NONE; n = k->nodes[n].next_cell) invalidate(k, k->nodes[n].rule, cell);
  }
}

/* THE DIRTY LISTS HOLD A CELL AT MOST ONCE: a cell is on dirty_list exactly
 * while its cell_dirty flag is set (kdirty likewise), and only a drain
 * (kernel_dirty, kernel_kdirty) or the kdirty pop clears a flag. A cell that
 * is cleared, freed or reused keeps its flag and its one entry, which reports
 * it once more at the next drain — a stale report the reader re-reads, never a
 * second entry — so a list never holds more than ncells ids, and fits its
 * table. (Until 2026-10-17 freeing, clearing and reusing reset the flag and
 * left the entry: a recycled cell, dirtied again, was listed again. Nothing
 * drains dirty_list in a browser — its reader is a native applier — so a long
 * scroll through a virtualized list ran it past cell_cap, into cell_dyn, the
 * table after it: subscriber lists corrupted, and a settle that never ended.) */
static void mark_dirty(dk_kernel *k, uint32_t cell) {
  if (!k->cell_dirty[cell]) { k->cell_dirty[cell] = 1; k->dirty_list[k->ndirty++] = cell; }
}

/* The write ring: every id the host appended is a cell whose value changed
 * (F64, gated in the table by the host) or a REF cell that moved. */
static void drain(dk_kernel *k) {
  uint32_t n = k->ring_count;
  if (n == 0) return;
  if (n > k->ring_cap) n = k->ring_cap;
  k->ring_count = 0;
  for (uint32_t i = 0; i < n; i++) {
    uint32_t cell = k->ring[i];
    if (cell >= k->ncells) continue;
    if ((k->cell_kind[cell] & 0x7f) == DK_F64) mark_dirty(k, cell);
    wake(k, cell);
  }
}

uint32_t *kernel_ring(dk_kernel *k, uint32_t *capacity_out) { if (capacity_out) *capacity_out = k->ring_cap; return k->ring; }
uint32_t *kernel_track_ring(dk_kernel *k, uint32_t *capacity_out) { if (capacity_out) *capacity_out = k->tring_cap; return k->tring; }
uint32_t *kernel_track_count(dk_kernel *k) { return &k->tring_count; }
/* Link every cell the host appended since the last drain: the reads before an
 * owner mark to the rule it names, the reads after the last mark to the ACTIVE
 * rule. */
static void drain_track(dk_kernel *k) {
  uint32_t n = k->tring_count;
  if (n == 0) return;
  if (n > k->tring_cap) n = k->tring_cap;
  /* ROOM FIRST: every read becomes an edge, and a read that finds no room would
   * be a dependency lost without a sound. The host grows the tables if these
   * reads may not fit (kernel_grow is safe here: nothing holds a table address)
   * — and it is asked BEFORE the count resets, because a growth carries the
   * ring's entries across by that count: reset first, the reads being drained
   * would not survive the move. */
  /* what is really there: never-used capacity plus the free list — a short
     free list does not cover a long batch */
  if (k->node_cap - k->nodes_used < n) CALL_RESERVE(k, n);
  k->tring_count = 0;
  uint32_t from = 0;
  for (uint32_t i = 0; i <= n; i++) {
    uint32_t owner;
    if (i == n) owner = k->active < 0 ? NONE : (uint32_t)k->active;
    else if (k->tring[i] & DK_TRACK_OWNER) owner = k->tring[i] & ~DK_TRACK_OWNER;
    else continue;
    for (uint32_t j = from; j < i; j++)
      if (track_for(k, owner, k->tring[j]) == DK_ERR_FULL) { CALL_ERROR(k, DK_ERR_FULL, owner); return; }
    from = i + 1;
  }
}
uint32_t *kernel_ring_count(dk_kernel *k) { return &k->ring_count; }
void kernel_flush(dk_kernel *k) { drain_track(k); drain(k); }

/* null over a cell: a change unless it already holds null */
static int set_null(dk_kernel *k, uint32_t cell) {
  if (cell >= k->ncells) return DK_ERR_BAD;
  if (k->running >= 0 && k->cell_writer[cell] < 0 && k->cell_owner[cell] == -1) note_writer(k, cell, k->running);
  if ((k->cell_kind[cell] & 0x7f) != DK_F64) { wake(k, cell); return DK_OK; }
  if (k->cell_null[cell]) return DK_OK;
  k->slots[cell] = 0.0; k->cell_null[cell] = 1;
  mark_dirty(k, cell);
  if (!k->cell_kdirty[cell]) { k->cell_kdirty[cell] = 1; k->kdirty_list[k->nkdirty++] = cell; }
  wake(k, cell);
  return DK_OK;
}

/* the one write path: gate, store, dirty, wake */
static int set_value(dk_kernel *k, uint32_t cell, double v) {
  if (cell >= k->ncells) return DK_ERR_BAD;
  /* (a write a rule's run makes names it the cell's writer, if none is: what reads it runs after it) */
  if (k->running >= 0 && k->cell_writer[cell] < 0 && k->cell_owner[cell] == -1) note_writer(k, cell, k->running);
  if ((k->cell_kind[cell] & 0x7f) != DK_F64) { wake(k, cell); return DK_OK; }
  if (k->slots[cell] == v && !k->cell_null[cell]) return DK_OK;   /* === : NaN never gates; a number over null is a change */
  k->slots[cell] = v; k->cell_null[cell] = 0;
  mark_dirty(k, cell);
  if (!k->cell_kdirty[cell]) { k->cell_kdirty[cell] = 1; k->kdirty_list[k->nkdirty++] = cell; }
  wake(k, cell);
  return DK_OK;
}

uint32_t kernel_kdirty(dk_kernel *k, uint32_t *out, uint32_t cap) {
  uint32_t n = k->nkdirty;
  for (uint32_t i = 0; i < n; i++) { if (i < cap) out[i] = k->kdirty_list[i]; k->cell_kdirty[k->kdirty_list[i]] = 0; }
  k->nkdirty = 0;
  return n;
}

int kernel_set(dk_kernel *k, uint32_t cell, double v) {
  drain_track(k);
  /* a host write: the host pushed already, so not a kernel-written cell */
  int r = set_value(k, cell, v);
  if (r == DK_OK && cell < k->ncells && k->cell_kdirty[cell] && k->nkdirty > 0 && k->kdirty_list[k->nkdirty - 1] == cell) { k->cell_kdirty[cell] = 0; k->nkdirty--; }
  return r;
}
void kernel_touch(dk_kernel *k, uint32_t cell) { drain_track(k); if (cell < k->ncells) wake(k, cell); }

/* ── reuse of the code and constant arenas ───────────────────────────────── */
/* A block of up to CODE_EXACT words — nearly every expression — is reused by
 * its exact length and never rounded. A longer one (a long expression, a list
 * of a layout's children) takes the smallest power of two that holds it, so it
 * too can be taken again by any later block of its class, however long: nothing
 * the arena hands out is lost to it. (Rounding every block cost about 1% on a
 * code-heavy program's boot: the arena grew more.) */
static uint32_t code_slot(uint32_t n, uint32_t *size) {
  if (n <= CODE_EXACT) { *size = n; return n; }
  uint32_t c = 7; while ((1u << c) < n) c++;   /* n > 64, so at least 128 */
  *size = 1u << c;
  return CODE_EXACT + 1 + (c - 7);
}
static int32_t code_take(dk_kernel *k, uint32_t n) {
  uint32_t size, s = code_slot(n, &size);
  if (n >= 1 && k->code_free[s] != NONE) {
    uint32_t off = k->code_free[s];
    k->code_free[s] = k->code[off]; k->free_code -= size;
    return (int32_t)off;
  }
  if (k->ncode + size > k->code_cap) return DK_ERR_FULL;
  uint32_t off = k->ncode;
  k->ncode += size;
  return (int32_t)off;
}
static void code_give(dk_kernel *k, uint32_t off, uint32_t n) {
  if (n == 0 || off < k->code_image || off + n > k->ncode) return;   /* the image's own code stays where it is */
  uint32_t size, s = code_slot(n, &size);
  k->code[off] = k->code_free[s];
  k->code_free[s] = off; k->free_code += size;
}
static void const_give(dk_kernel *k, uint32_t i) {
  if (i < k->const_image || i >= k->nconsts) return;
  k->consts[i] = (double)k->const_free;
  k->const_free = i; k->free_consts++;
}
/* An EXPR rule's constants are the CONST operands of its bytecode — each its
 * own (the binder adds them per rule), though one may be named twice. */
static void give_rule_storage(dk_kernel *k, Rule *r) {
  if (r->ncode == 0) return;
  if (r->kind == DK_EXPR && r->code0 >= k->code_image) {
    uint32_t seen[CONST_SEEN]; uint32_t nseen = 0;
    const uint32_t *c = k->code + r->code0, *end = c + r->ncode;
    while (c < end) {
      uint32_t op = *c++;
      if (op == DK_OP_END) break;
      if (op == DK_OP_LOAD) { c++; continue; }
      if (op != DK_OP_CONST) continue;
      uint32_t i = *c++, dup = 0;
      for (uint32_t j = 0; j < nseen; j++) if (seen[j] == i) { dup = 1; break; }
      if (dup) continue;
      if (nseen < CONST_SEEN) seen[nseen++] = i;
      const_give(k, i);
    }
    code_give(k, r->code0, r->ncode);
  } else if (r->kind == DK_EXTENT || r->kind == DK_LAYOUT) {
    code_give(k, r->code0, r->ncode);
  }
  r->ncode = 0;
}

static void free_rule(dk_kernel *k, uint32_t rule) {
  Rule *r = &k->rules[rule];
  for (uint32_t c = r->whead; c != NONE;) {
    uint32_t next = k->cell_wnext[c];
    k->cell_wnext[c] = NONE; k->cell_wprev[c] = NONE;
    if (k->cell_writer[c] == (int32_t)rule) k->cell_writer[c] = -1;
    c = next;
  }
  r->whead = NONE;
  leave_loop(k, rule);
  give_rule_storage(k, r);
  r->dyn_head = k->rule_free; k->rule_free = rule; k->free_rules++;
}

void kernel_dispose(dk_kernel *k, uint32_t rule) {
  if (rule >= k->nrules) return;
  Rule *r = &k->rules[rule];
  if (r->state & ST_DEAD) return;
  r->state |= ST_DEAD;
  unlink_all(k, rule);
  if (r->owns >= 0 && k->cell_owner[r->owns] == (int32_t)rule) k->cell_owner[r->owns] = -1;
  r->owns = -1;
  if (r->state & ST_QUEUED) { q_unlink(k, rule); r->state &= (uint8_t)~ST_QUEUED; }
  /* else: freed when its own run ends — a body that tears down the view owning it disposes the rule
     it is running in */
  if (!(r->state & ST_RUNNING)) free_rule(k, rule);
}

int kernel_write(dk_kernel *k, uint32_t cell, double v) {
  drain_track(k);
  if (cell >= k->ncells) return DK_ERR_BAD;
  int32_t owner = k->cell_owner[cell];
  if (owner >= 0) {
    if (!(k->rules[owner].flags & DK_YIELDING)) return DK_ERR_OWNED;
    kernel_dispose(k, (uint32_t)owner);
    k->cell_owner[cell] = -1;
  }
  k->cell_set[cell] = 1;
  int r = set_value(k, cell, v);
  if (r == DK_OK && k->cell_kdirty[cell] && k->nkdirty > 0 && k->kdirty_list[k->nkdirty - 1] == cell) { k->cell_kdirty[cell] = 0; k->nkdirty--; }
  return r;
}

int kernel_own(dk_kernel *k, uint32_t cell, uint32_t rule) {
  if (cell >= k->ncells || rule >= k->nrules) return DK_ERR_BAD;
  int32_t prior = k->cell_owner[cell];
  if (prior < -1) return DK_ERR_BAD;   /* a free cell: its owner word is the free list's */
  if (prior >= 0 && (k->rules[prior].flags & DK_YIELDING)) { kernel_dispose(k, (uint32_t)prior); }
  else if (prior >= 0) return DK_ERR_BOUND;
  k->cell_owner[cell] = (int32_t)rule;
  k->rules[rule].owns = (int32_t)cell;
  if (cell < k->nstatic) for (uint32_t i = k->sub_off[cell]; i < k->sub_off[cell + 1]; i++) order_above(k, k->sub[i], (int32_t)rule);
  for (uint32_t n = k->cell_dyn[cell]; n != NONE; n = k->nodes[n].next_cell) order_above(k, k->nodes[n].rule, (int32_t)rule);
  return DK_OK;
}

/* Mark or unmark a rule as sizing its slot from the parent's (DK_PERCENT):
 * a size whose { } reads the parent's size in only some branches is marked
 * by the branch its last run took, so the content size skips it only then. */
void kernel_set_percent(dk_kernel *k, uint32_t rule, int on) {
  if (rule >= k->nrules) return;
  if (on) k->rules[rule].flags |= DK_PERCENT; else k->rules[rule].flags &= (uint8_t)~DK_PERCENT;
}

void kernel_release(dk_kernel *k, uint32_t cell, uint32_t rule) {
  if (cell < k->ncells && k->cell_owner[cell] == (int32_t)rule) k->cell_owner[cell] = -1;
}

/* ── EXPR ───────────────────────────────────────────────────────────────── */
#define STACK 64
/* Each stack entry carries a null bit beside its number (a null's number is
 * 0, which is what arithmetic and ordering read: JavaScript's null there).
 * Every operator yields a non-null number but LOAD, NULL, SELECT and COALESCE,
 * which pass a value through; == and != compare null as JavaScript does. */
static double eval(dk_kernel *k, const Rule *r, int *isnull) {
  double st[STACK]; uint8_t nl[STACK]; uint32_t sp = 0;
  const uint32_t *c = k->code + r->code0, *end = c + r->ncode;
#define POP() (st[--sp])
#define PUSH(x) do { if (sp < STACK) { nl[sp] = 0; st[sp++] = (x); } } while (0)
#define PUSHN(x, n) do { if (sp < STACK) { nl[sp] = (n); st[sp++] = (x); } } while (0)
#define BIN(expr) do { double b = POP(), a = POP(); PUSH(expr); } while (0)
  while (c < end) {
    switch (*c++) {
      case DK_OP_END: goto done;
      case DK_OP_LOAD: { uint32_t cell = *c++; if (cell < k->ncells) PUSHN(k->slots[cell], k->cell_null[cell]); else PUSH(0.0); break; }
      case DK_OP_CONST: { uint32_t i = *c++; PUSH(i < k->nconsts ? k->consts[i] : 0.0); break; }
      case DK_OP_NULL: PUSHN(0.0, 1); break;
      case DK_OP_COALESCE: { uint8_t nb = nl[sp - 1]; double b = POP(); uint8_t na = nl[sp - 1]; double a = POP(); if (na) PUSHN(b, nb); else PUSH(a); break; }
      case DK_OP_ADD: BIN(a + b); break;
      case DK_OP_SUB: BIN(a - b); break;
      case DK_OP_MUL: BIN(a * b); break;
      case DK_OP_DIV: BIN(a / b); break;
      case DK_OP_MOD: BIN(a - b * __builtin_trunc(a / b)); break;
      case DK_OP_NEG: { double a = POP(); PUSH(-a); break; }
      case DK_OP_MIN: BIN(a < b ? a : (b < a ? b : (a != a ? a : b))); break;
      case DK_OP_MAX: BIN(a > b ? a : (b > a ? b : (a != a ? a : b))); break;
      case DK_OP_ABS: { double a = POP(); PUSH(__builtin_fabs(a)); break; }
      case DK_OP_FLOOR: { double a = POP(); PUSH(__builtin_floor(a)); break; }
      case DK_OP_CEIL: { double a = POP(); PUSH(__builtin_ceil(a)); break; }
      case DK_OP_ROUND: { double a = POP(); PUSH(__builtin_floor(a + 0.5)); break; }   /* Math.round */
      case DK_OP_SQRT: { double a = POP(); PUSH(__builtin_sqrt(a)); break; }
      case DK_OP_LT: BIN(a < b ? 1.0 : 0.0); break;
      case DK_OP_LE: BIN(a <= b ? 1.0 : 0.0); break;
      case DK_OP_GT: BIN(a > b ? 1.0 : 0.0); break;
      case DK_OP_GE: BIN(a >= b ? 1.0 : 0.0); break;
      case DK_OP_EQ: case DK_OP_NE: {
        uint8_t nb = nl[sp - 1]; double b = POP(); uint8_t na = nl[sp - 1]; double a = POP();
        int eq = (na || nb) ? (na && nb) : (a == b);   /* null == null; null != every number */
        PUSH((eq == (c[-1] == DK_OP_EQ)) ? 1.0 : 0.0); break;
      }
      /* JS truthiness: 0, -0 and NaN are false */
#define TRUTHY(x) ((x) == (x) && (x) != 0.0)
      case DK_OP_AND: BIN((TRUTHY(a) && TRUTHY(b)) ? 1.0 : 0.0); break;
      case DK_OP_OR: BIN((TRUTHY(a) || TRUTHY(b)) ? 1.0 : 0.0); break;
      case DK_OP_NOT: { double a = POP(); PUSH(TRUTHY(a) ? 0.0 : 1.0); break; }
      case DK_OP_SELECT: {
        uint8_t nb = nl[sp - 1]; double b = POP(); uint8_t na = nl[sp - 1]; double a = POP(); double cnd = POP();
        if (TRUTHY(cnd)) PUSHN(a, na); else PUSHN(b, nb); break;
      }
      case DK_OP_CLAMP: { double hi = POP(), lo = POP(), x = POP(); PUSH(x < lo ? lo : (x > hi ? hi : x)); break; }
      default: goto done;
    }
  }
done:
  *isnull = sp ? nl[sp - 1] : 0;
  return sp ? st[sp - 1] : 0.0;
#undef POP
#undef PUSH
#undef PUSHN
#undef BIN
}

/* ── run ────────────────────────────────────────────────────────────────── */
static double vis_run(dk_kernel *k, Rule *r);
static double extent_run(dk_kernel *k, Rule *r);
static double layout_run(dk_kernel *k, Rule *r);
static void apply(dk_kernel *k, Rule *r, double v, int isnull) {
  if (r->target < 0) return;                          /* the host applied it */
  uint32_t cell = (uint32_t)r->target;
  if ((k->cell_kind[cell] & 0x7f) == DK_REF) { if (v != 0.0) wake(k, cell); return; }
  if (isnull) set_null(k, cell); else set_value(k, cell, v);
}

static int run(dk_kernel *k, uint32_t rule) {
  Rule *r = &k->rules[rule];
  double v; int isnull = 0;
  drain_track(k);   /* reads appended by the rule that is active now (a nested run) link to it before we switch */
  drain(k);   /* writes the host made since the last drain wake their dependents before this run */
  r = &k->rules[rule];
  uint8_t wasRunning = r->state & ST_RUNNING;
  r->state |= ST_RUNNING;
  r->ranat = ++k->run_seq;
  int32_t ran_was = k->running;
  k->running = (int32_t)rule;
  switch (r->kind) {
    case DK_EXPR: v = eval(k, r, &isnull); break;
    case DK_BODY: k->body_null = 0; v = CALL_BODY(k, rule, r->elem, r->target); r = &k->rules[rule]; isnull = k->body_null; k->body_null = 0; break;   /* a body may grow the tables */
    case DK_VIS: v = vis_run(k, r); break;
    case DK_EXTENT: v = extent_run(k, r); break;
    case DK_LAYOUT: v = layout_run(k, r); break;
    case DK_DYNAMIC: {
      unlink_all(k, rule);
      r->serial = ++k->serial; if (r->serial == 0) r->serial = ++k->serial;   /* 0 = never */
      int32_t prev = k->active; k->active = (int32_t)rule;
      k->body_null = 0;
      v = CALL_BODY(k, rule, r->elem, r->target);
      isnull = k->body_null; k->body_null = 0;
      r = &k->rules[rule];   /* a body may grow the tables */
      drain_track(k);   /* the body's reads, appended while it ran */
      k->active = prev;
      break;
    }
    default: r->state &= (uint8_t)~ST_RUNNING; k->running = ran_was; return DK_ERR_BAD;
  }
  k->running = ran_was;
  r = &k->rules[rule];
  if (!wasRunning) r->state &= (uint8_t)~ST_RUNNING;
  if (r->state & ST_DEAD) {
    /* disposed by its own body: nothing lands, and the slot is freed now that
       nothing is running in it (unless a queue entry still names it) */
    if (!wasRunning && !(r->state & ST_QUEUED)) free_rule(k, rule);
    return DK_OK;
  }
  r->state &= (uint8_t)~(ST_REWIRE | ST_UNLANDED);
  apply(k, r, v, isnull);
  drain(k);   /* … and the writes the body made wake theirs */
  return DK_OK;
}

/* THE PULL. A host-initiated run (a rule's first evaluation at bind, in the install batch) reads
 * cells whose writers may still be queued — their inputs moved and the settle that recomputes them
 * has not come. Those run first, theirs before them, so the first computed value a spring primes
 * from, or an init handler reads, is the value the world settles to. A settle needs no pull: it runs
 * the lowest height first. */
static int run_queued(dk_kernel *k, uint32_t rule);
/* ONE VISIT PER PULL: a rule the pull has reached is not entered again. Without
 * the mark, queued rules that read one another (a view's extent and the children
 * it measures, each queued) were walked again down every path to them, to the
 * depth limit — a count that grows with the paths, not the rules: a row of
 * twenty-four replicated seats hung the page (Venue run 14). */
static int pull(dk_kernel *k, uint32_t rule, int depth);
static int pull_owner(dk_kernel *k, uint32_t rule, int32_t o, int depth) {
  if (o < 0 || (uint32_t)o >= k->nrules || (uint32_t)o == rule) return DK_OK;
  if ((k->rules[o].state & (ST_QUEUED | ST_DEAD | ST_SUSPENDED)) != ST_QUEUED) return DK_OK;
  if (k->rules[o].pulled == k->pull_gen) return DK_OK;
  /* (a rule running, or held by a pull further out, is not entered: its own turn is coming) */
  if (k->rules[o].state & ST_RUNNING) return DK_OK;
  k->rules[o].pulled = k->pull_gen;
  /* (held while its own writers run, as kernel_run holds the rule asked for: one of them may dispose
     it, and it is then freed here, never run, its id given to no rule meanwhile) */
  k->rules[o].state |= ST_RUNNING;
  int e = pull(k, (uint32_t)o, depth + 1);
  k->rules[o].state &= (uint8_t)~ST_RUNNING;
  if (k->rules[o].state & ST_DEAD) { free_rule(k, (uint32_t)o); return e; }
  if (e != DK_OK) return e;
  if (!(k->rules[o].state & ST_QUEUED)) return DK_OK;
  q_unlink(k, (uint32_t)o);
  /* (run, and not counted against the settle's limit: a pull runs a writer once — its visits — so it
     cannot loop, and the count would add up over every request made between two settles. A handler
     that built 150 views and read a total after each had its 101st refused as a cycle, the writer
     left unqueued and unrun.) */
  k->rules[o].state &= (uint8_t)~ST_QUEUED;
  if (k->rules[o].state & ST_SUSPENDED) return DK_OK;
  return run(k, (uint32_t)o);
}
static int pull(dk_kernel *k, uint32_t rule, int depth) {
  if (depth > 64) return DK_OK;
  /* no table pointer is held across the recursion: a run it makes may grow the tables */
  /* THE RULE'S READS ARE WALKED ONLY WHILE THEY ARE ITS OWN. A writer run here may dispose the rule
     or run it (the walk ends), free a cell it reads (that read's node goes), or give all its reads
     back and link others without running it — its view's children changed, it was suspended, it was
     rewired (relinks). In the last two cases the walk starts again from the head: the writers
     already seen are passed at once. */
  uint32_t ran = k->rules[rule].ranat;
  for (uint32_t i = 0; i < k->rules[rule].nedge; i++) {
    int e = pull_owner(k, rule, writer_of(k, k->edges[k->rules[rule].edge0 + i]), depth);
    if (e != DK_OK) return e;
    if ((k->rules[rule].state & ST_DEAD) || k->rules[rule].ranat != ran) return DK_OK;
  }
  uint32_t n = k->rules[rule].dyn_head;
  while (n != NONE) {
    uint32_t gen = k->cell_gen, rl = k->rules[rule].relinks;
    int e = pull_owner(k, rule, writer_of(k, k->nodes[n].cell), depth);
    if (e != DK_OK) return e;
    /* (dead, or run meanwhile — a settle some body began ran it, and its reads are new: the walk ends) */
    if ((k->rules[rule].state & ST_DEAD) || k->rules[rule].ranat != ran) return DK_OK;
    /* (begun again only after a writer ran — each runs once a pull — so the walk ends) */
    if (k->cell_gen != gen || k->rules[rule].relinks != rl) { n = k->rules[rule].dyn_head; continue; }
    n = k->nodes[n].next_rule;
  }
  return DK_OK;
}
int kernel_run(dk_kernel *k, uint32_t rule) {
  if (rule >= k->nrules) return DK_ERR_BAD;
  if (k->rules[rule].state & ST_DEAD) return DK_OK;   /* disposed: nothing to run (a freed rule's lists are the free list's) */
  drain(k);
  /* ONE SET OF VISITS PER OUTERMOST REQUEST: a run a body asks for while a pull is going on (binding
     a row inside a writer the pull ran) shares that pull's visits — with visits of its own, what the
     outer pull had seen was forgotten, and it entered the rule it was holding. */
  if (k->pull_depth == 0 && ++k->pull_gen == 0) ++k->pull_gen;   /* 0 = never visited */
  k->rules[rule].pulled = k->pull_gen;
  uint32_t ran = k->rules[rule].ranat;
  k->pull_depth++;
  /* THE RULE IS HELD WHILE ITS WRITERS RUN: one of them may take down the view it belongs to (a
     list's rule, discarding a row), which disposes this rule. Held as running, it is not freed under
     the pull — its id given to no other rule — and, dead when the pull returns, it is freed here and
     not run. */
  uint8_t held = k->rules[rule].state & ST_RUNNING;
  k->rules[rule].state |= ST_RUNNING;
  int e = pull(k, rule, 0);
  k->pull_depth--;
  if (!held) k->rules[rule].state &= (uint8_t)~ST_RUNNING;
  if (k->rules[rule].state & ST_DEAD) { if (!held) free_rule(k, rule); return e; }
  if (e != DK_OK) return e;
  /* (run already, by a settle a body began during the pull, and not woken since — the writes still
     in the ring taken first — it is current) */
  drain(k);
  if (k->rules[rule].ranat != ran && !(k->rules[rule].state & ST_QUEUED)) return DK_OK;
  /* (out of the queue, as a writer the pull runs is: run now, it is current until it is woken again.
     Not one run from inside its own run: the outer run lands its older value last, so the rule is
     still to run again) */
  if (!held && (k->rules[rule].state & ST_QUEUED)) { q_unlink(k, rule); k->rules[rule].state &= (uint8_t)~ST_QUEUED; }
  return run(k, rule);
}

/* A suspended rule keeps its place in the graph: a wake while suspended is
 * dropped (run_queued skips it) and resume runs it against current values. Only
 * a DYNAMIC rule's edges go — it re-tracks its reads on every run. A static
 * rule's edges came from the compile (addRule) and nothing re-links them, so
 * unlinking them left a resumed rule — a slot a State released, or one an
 * Animator handed back — landing once and never waking again. */
void kernel_suspend(dk_kernel *k, uint32_t rule) {
  if (rule >= k->nrules) return;
  Rule *r = &k->rules[rule];
  if (r->state & ST_DEAD) return;   /* disposed: a freed rule's dyn_head is the free list's link */
  if (r->state & ST_QUEUED) q_unlink(k, rule);
  r->state |= ST_SUSPENDED; r->state &= (uint8_t)~ST_QUEUED;
  if (r->kind == DK_DYNAMIC) { unlink_all(k, rule); r->state |= ST_REWIRE; }
}

int kernel_resume(dk_kernel *k, uint32_t rule) {
  if (rule >= k->nrules) return DK_ERR_BAD;
  Rule *r = &k->rules[rule];
  if (!(r->state & ST_SUSPENDED)) return DK_OK;
  if (r->state & ST_DEAD) return DK_OK;   /* disposed while suspended: nothing to run, and running it would free it again */
  r->state &= (uint8_t)~ST_SUSPENDED;
  return run(k, rule);
}

static int run_queued(dk_kernel *k, uint32_t rule) {
  Rule *r = &k->rules[rule];
  if (!(r->state & ST_QUEUED)) return DK_OK;
  r->state &= (uint8_t)~ST_QUEUED;
  if (r->state & ST_DEAD) { free_rule(k, rule); return DK_OK; }
  if (r->state & ST_SUSPENDED) return DK_OK;
  if (r->stamp != k->stamp) { r->stamp = k->stamp; r->runs = 0; }
  if (++r->runs > DK_CYCLE_LIMIT) return DK_ERR_CYCLE;
  return run(k, rule);
}

static void abandon(dk_kernel *k) {
  for (uint32_t r = q_pop(k); r != NONE; r = q_pop(k)) {
    k->rules[r].state &= (uint8_t)~ST_QUEUED;
    if (k->rules[r].state & ST_DEAD) free_rule(k, r);
  }
}

/* After an abort: what is still queued (or still in the write ring) stays, and
 * a settle is scheduled to run it. A step or a change handler that threw says
 * nothing about the rules queued behind it — their inputs moved, and dropping
 * them left each holding a value the world had left until one of its own
 * inputs happened to move again. */
static void rearm(dk_kernel *k) {
  if (k->qcount[0] == 0 && k->qcount[1] == 0 && k->ring_count == 0) return;
  if (!k->pending) { k->pending = 1; CALL_SCHEDULE(k); }
}

int32_t kernel_settle(dk_kernel *k) {
  if (k->flushing) return 0;
  k->pending = 0; k->aborted = 0;
  k->flushing = 1;
  drain(k);
  /* (heights far above the rules there are: renumbered, so the queue's walk over empty heights and
     the room it takes stay in proportion to the program) */
  if (crowded(k)) renumber(k);
  int32_t runs = 0; int err = DK_OK; uint32_t bad = NONE;
  for (uint32_t passes = 0;;) {
    k->stamp++;
    /* the lowest height first: what a rule reads is written before it runs (outside a loop) */
    for (uint32_t rule = q_pop(k); rule != NONE; rule = q_pop(k)) {
      runs++;
      err = run_queued(k, rule);
      if (err != DK_OK) { bad = rule; goto out; }
      if (k->aborted) { err = DK_ERR_ABORT; bad = rule; goto out; }
    }
    if (k->aborted) { err = DK_ERR_ABORT; goto out; }
    if (!CALL_AFTER(k)) {
      if (k->aborted) { err = DK_ERR_ABORT; goto out; }
      int fired = CALL_CHANGES(k);
      drain(k);
      if (!fired && k->qcount[0] == 0 && k->qcount[1] == 0) break;
      if (k->aborted) { err = DK_ERR_ABORT; goto out; }
      if (++passes > DK_AFTER_LIMIT) { err = DK_ERR_AFTER; goto out; }
      continue;
    }
    drain(k);
    if (++passes > DK_AFTER_LIMIT) { err = DK_ERR_AFTER; goto out; }
  }
out:
  k->flushing = 0; k->aborted = 0;
  /* a CYCLE or a STORM drops what is still queued: running it again would only
     repeat the loop; an ABORT keeps it for the next settle (rearm) */
  if (err == DK_ERR_ABORT) rearm(k); else abandon(k);
  CALL_END(k);
  if (err != DK_OK) { CALL_ERROR(k, err, bad); return err; }
  return runs;
}

const uint32_t *kernel_dirty_list(dk_kernel *k) { return k->dirty_list; }
const uint32_t *kernel_kdirty_list(dk_kernel *k) { return k->kdirty_list; }
uint32_t kernel_dirty(dk_kernel *k, uint32_t *out, uint32_t cap) {
  uint32_t n = k->ndirty;
  for (uint32_t i = 0; i < n; i++) { if (i < cap) out[i] = k->dirty_list[i]; k->cell_dirty[k->dirty_list[i]] = 0; }
  k->ndirty = 0;
  return n;
}

int32_t kernel_add_rule(dk_kernel *k, int32_t target, uint8_t kind, uint8_t flags,
                        const uint32_t *edges, uint32_t nedges,
                        const uint32_t *code, uint32_t ncode, uint32_t body) {
  if (target >= (int32_t)k->ncells) return DK_ERR_BAD;
  uint32_t code0 = 0;
  if (kind == DK_EXPR) {
    code0 = (uint32_t)(uintptr_t)code;   /* an offset from kernel_add_code */
    if (code0 + ncode > k->ncode) return DK_ERR_BAD;
  }
  /* A CALL REFUSED FOR ROOM HAS CHANGED NOTHING: the room for every read is found before the rule is
     made. (Refused part-way, the half-made rule stayed — dead, never freed, still noted as its
     target's writer — and the rule made again after the tables grew was ordered around it.) */
  if (k->rule_free == NONE && k->nrules >= k->rule_cap) return DK_ERR_FULL;
  if (k->node_cap - k->nodes_used < nedges) return DK_ERR_FULL;
  for (uint32_t i = 0; i < nedges; i++) if (edges[i] >= k->ncells) return DK_ERR_BAD;
  uint32_t id;
  if (k->rule_free != NONE) { id = k->rule_free; k->rule_free = k->rules[id].dyn_head; k->free_rules--; }
  else id = k->nrules++;
  Rule *r = &k->rules[id];
  r->target = target; r->elem = elem_of(k, target); r->kind = kind; r->flags = flags; r->state = 0;
  r->phase = (flags & DK_PHASE1) ? 1 : 0;
  r->edge0 = 0; r->nedge = 0; r->code0 = code0; r->ncode = kind == DK_EXPR ? ncode : 0; r->body = body;
  r->stamp = 0; r->runs = 0; r->dyn_head = NONE; r->serial = 0; r->owns = -1; r->pulled = 0; r->ranat = 0;
  r->height = 0; r->loop = NONE; r->lnext = r->lprev = NONE; r->lsize = 0; r->qnext = r->qprev = NONE; r->whead = NONE;
  if (target >= 0) note_writer(k, (uint32_t)target, (int32_t)id);
  for (uint32_t i = 0; i < nedges; i++) {
    int e = link(k, id, edges[i]);
    if (e != DK_OK) { unlink_all(k, id); r->state |= ST_DEAD; free_rule(k, id); return e; }   /* (never: the room was found) */
  }
  return (int32_t)id;
}

/* ── runtime cells, rewiring, state, abort ──────────────────────────────── */
int32_t kernel_add_cell(dk_kernel *k, uint8_t kind, int structural) {
  uint32_t id;
  if (k->cell_free != NONE) { id = k->cell_free; k->cell_free = FREE_NEXT(k->cell_owner[id]); k->free_cells--; }
  else { if (k->ncells >= k->cell_cap) return DK_ERR_FULL; id = k->ncells++; k->cell_dirty[id] = 0; k->cell_kdirty[id] = 0; }
  /* a reused id keeps its dirty flags: they mark its entries on the dirty lists */
  k->cell_kind[id] = (uint8_t)((kind & 0x7f) | (structural ? 0x80 : 0));
  k->cell_owner[id] = -1; k->cell_writer[id] = -1; k->cell_wnext[id] = NONE; k->cell_wprev[id] = NONE; k->cell_set[id] = 0; k->cell_dyn[id] = NONE; k->cell_dyn_tail[id] = NONE; k->cell_mark[id] = 0;
  k->cell_elem[id] = NONE; k->slots[id] = 0.0; k->cell_null[id] = 0;
  return (int32_t)id;
}

void kernel_free_cell(dk_kernel *k, uint32_t cell) {
  if (cell >= k->ncells || k->cell_owner[cell] < -1) return;   /* bad or already free */
  k->cell_gen++;
  /* drop every dynamic subscription on it (the subscribers keep their other edges) */
  uint32_t n = k->cell_dyn[cell];
  while (n != NONE) {
    Node *nd = &k->nodes[n]; uint32_t next = nd->next_cell;
    unlink_rule(k, n);
    nd->next_rule = k->node_free; k->node_free = n; k->nodes_used--;
    n = next;
  }
  k->cell_dyn[cell] = NONE; k->cell_dyn_tail[cell] = NONE; k->cell_mark[cell] = 0;   /* its dirty flags stay with their entries (mark_dirty) */
  drop_writer(k, cell);
  k->cell_owner[cell] = FREE_LINK(k->cell_free);    /* link into the free list */
  k->cell_free = cell; k->free_cells++;
}

int kernel_rewire(dk_kernel *k, uint32_t rule, const uint32_t *edges, uint32_t nedges) {
  if (rule >= k->nrules || (k->rules[rule].state & ST_DEAD)) return DK_ERR_BAD;
  for (uint32_t i = 0; i < nedges; i++) if (edges[i] >= k->ncells) return DK_ERR_BAD;
  unlink_all(k, rule);
  k->rules[rule].serial = ++k->serial;
  /* (its old reads given back, is there room for the new? Refused here, it is asked again whole) */
  if (k->node_cap - k->nodes_used < nedges) return DK_ERR_FULL;
  for (uint32_t i = 0; i < nedges; i++) {
    int e = link(k, rule, edges[i]);
    if (e != DK_OK) return e;
  }
  k->rules[rule].state &= (uint8_t)~ST_REWIRE;
  return DK_OK;
}

uint32_t kernel_state(dk_kernel *k, uint32_t rule) { return rule < k->nrules ? k->rules[rule].state : (uint32_t)ST_DEAD; }
uint8_t *kernel_state_ptr(dk_kernel *k, uint32_t *stride_out) { if (stride_out) *stride_out = (uint32_t)sizeof(Rule); return &k->rules[0].state; }
uint32_t kernel_rule_cap(dk_kernel *k) { return k->rule_cap; }
int32_t *kernel_pending_ptr(dk_kernel *k) { return &k->pending; }
uint32_t *kernel_cell_dyn_ptr(dk_kernel *k) { return k->cell_dyn; }
uint32_t kernel_static_cells(dk_kernel *k) { return k->nstatic; }
void kernel_abort(dk_kernel *k) { k->aborted = 1; }

uint32_t kernel_deps(dk_kernel *k, uint32_t rule, uint32_t *out, uint32_t cap) {
  if (rule >= k->nrules) return 0;
  const Rule *r = &k->rules[rule];
  uint32_t n = 0;
  for (uint32_t e = 0; e < r->nedge; e++) { if (n < cap) out[n] = k->edges[r->edge0 + e]; n++; }
  for (uint32_t nd = r->dyn_head; nd != NONE; nd = k->nodes[nd].next_rule) { if (n < cap) out[n] = k->nodes[nd].cell; n++; }
  return n;
}

uint32_t kernel_runs(dk_kernel *k, uint32_t rule) {
  if (rule >= k->nrules) return 0;
  const Rule *r = &k->rules[rule];
  return r->stamp == k->stamp ? (uint32_t)r->runs : 0;
}

int32_t kernel_add_cells(dk_kernel *k, uint32_t n, uint8_t kind) {
  if (n == 0) return DK_ERR_BAD;
  if (k->ncells + n > k->cell_cap) return DK_ERR_FULL;
  uint32_t base = k->ncells; k->ncells += n;
  for (uint32_t id = base; id < base + n; id++) {
    k->cell_kind[id] = (uint8_t)(kind & 0x7f);
    k->cell_owner[id] = -1; k->cell_writer[id] = -1; k->cell_wnext[id] = NONE; k->cell_wprev[id] = NONE; k->cell_set[id] = 0; k->cell_dirty[id] = 0; k->cell_dyn[id] = NONE; k->cell_dyn_tail[id] = NONE; k->cell_mark[id] = 0;
    k->cell_elem[id] = NONE; k->slots[id] = 0.0; k->cell_kdirty[id] = 0; k->cell_null[id] = 0;
  }
  return (int32_t)base;
}

void kernel_clear_cells(dk_kernel *k, uint32_t base, uint32_t n) {
  if (base + n > k->ncells) return;
  k->cell_gen++;
  for (uint32_t cell = base; cell < base + n; cell++) {
    uint32_t nd = k->cell_dyn[cell];
    while (nd != NONE) {
      Node *node = &k->nodes[nd]; uint32_t next = node->next_cell;
      unlink_rule(k, nd);
      node->next_rule = k->node_free; k->node_free = nd; k->nodes_used--;
      nd = next;
    }
    k->cell_dyn[cell] = NONE; k->cell_dyn_tail[cell] = NONE; k->cell_mark[cell] = 0;
    /* (its writer too: a block given to a new view is not written by its last life's rules) */
    drop_writer(k, cell);
    k->cell_owner[cell] = -1; k->cell_set[cell] = 0; k->slots[cell] = 0.0; k->cell_null[cell] = 0;   /* dirty flags stay (mark_dirty) */
  }
}

/* ── views + the visibility rule ────────────────────────────────────────── */
void kernel_view_layout(dk_kernel *k, const dk_view_layout *layout) {
  k->vl = *layout; k->vl_set = 1;
  /* one past the deepest field: a block whose base leaves this much room is
     a block (the extent and the stack check a child word against it) */
  /* (with an extension slot, the block itself holds only the core fields and that slot) */
  const uint32_t *f = (const uint32_t *)layout;
  uint32_t span = 0;
  if (layout->xbase != NONE) {
    const uint32_t core[] = { layout->x, layout->y, layout->width, layout->height, layout->visible, layout->ignoreClip, layout->xbase };
    for (uint32_t i = 0; i < sizeof core / sizeof core[0]; i++) if (core[i] + 1 > span) span = core[i] + 1;
  } else for (uint32_t i = 0; i < sizeof *layout / sizeof f[0]; i++) if (f[i] != NONE && f[i] + 1 > span) span = f[i] + 1;
  k->vl_span = span;
}
void kernel_view_dpr_cell(dk_kernel *k, uint32_t cell) { k->dpr_cell = cell; }

int32_t kernel_view_add(dk_kernel *k, uint32_t base, int32_t parent_view) {
  uint32_t id;
  if (k->view_free != NONE) { id = k->view_free; k->view_free = k->elems[id].nslots; k->free_views--; }
  else { if (k->nelems >= k->elem_cap) return DK_ERR_FULL; id = k->nelems++; }
  k->elems[id].base = base; k->elems[id].parent = parent_view < 0 ? NONE : (uint32_t)parent_view; k->elems[id].nslots = 0;
  return (int32_t)id;
}
void kernel_view_parent(dk_kernel *k, uint32_t view, int32_t parent_view) {
  if (view < k->nelems) k->elems[view].parent = parent_view < 0 ? NONE : (uint32_t)parent_view;
}
void kernel_view_remove(dk_kernel *k, uint32_t view) {
  if (view >= k->nelems) return;
  k->elems[view].base = NONE; k->elems[view].parent = NONE;
  k->elems[view].nslots = k->view_free; k->view_free = view; k->free_views++;   /* nslots doubles as the free link */
}

#define VS(view, field) (k->slots[k->elems[view].base + k->vl.field])
/* THE EXTENSION (declare_kernel.h dk_view_layout.xbase): a view's transform, scroll and visibility
 * fields, in its own block or a shared one. A shared one never changes: nothing links its cells. */
static inline uint32_t xb_of(const dk_kernel *k, uint32_t base) {
  if (k->vl.xbase == NONE) return base;
  double v = k->slots[base + k->vl.xbase];
  return v < 0 ? (uint32_t)(-v - 1) : (uint32_t)v;
}
static inline int xb_shared(const dk_kernel *k, uint32_t base) { return k->vl.xbase != NONE && k->slots[base + k->vl.xbase] < 0; }
#define VX(view, field) (k->slots[xb_of(k, k->elems[view].base) + k->vl.field])
#define VBX(base, field) (k->slots[xb_of(k, (base)) + k->vl.field])
/* link a block's fields: its core ones, then its extension's (unless shared) */
static int link_fields(dk_kernel *k, uint32_t rule, uint32_t base, const uint32_t *core, uint32_t ncore, const uint32_t *ext, uint32_t next) {
  for (uint32_t i = 0; i < ncore; i++) { int e = link(k, rule, base + core[i]); if (e != DK_OK) return e; }
  if (next == 0 || xb_shared(k, base)) return DK_OK;
  uint32_t xb = xb_of(k, base);
  for (uint32_t i = 0; i < next; i++) { int e = link(k, rule, xb + ext[i]); if (e != DK_OK) return e; }
  return DK_OK;
}

/* The affine walk — affine.ts fromParts/compose/boxThrough/scaleOf, term for term. */
static int vis_own(dk_kernel *k, uint32_t n, double m[6]) {   /* localAffine(n); returns 0 when identity */
  double sc = VX(n, scale), sx = VX(n, scaleX), sy = VX(n, scaleY), rot = VX(n, rotation), kx = VX(n, skewX), ky = VX(n, skewY);
  if (sc == 1 && sx == 1 && sy == 1 && rot == 0 && kx == 0 && ky == 0) return 0;
  double px = VX(n, pivotX), py = VX(n, pivotY);
  double SX = sc * sx, SY = sc * sy;
  double tkx = dk_tan((kx * 3.141592653589793) / 180), tky = dk_tan((ky * 3.141592653589793) / 180);
  double r = (rot * 3.141592653589793) / 180, cr = dk_cos(r), sr = dk_sin(r);
  double a0 = SX, b0 = tky * SX, c0 = tkx * SY, d0 = SY;
  double a = cr * a0 - sr * b0, b = sr * a0 + cr * b0;
  double c = cr * c0 - sr * d0, d = sr * c0 + cr * d0;
  m[0] = a; m[1] = b; m[2] = c; m[3] = d; m[4] = px - (a * px + c * py); m[5] = py - (b * px + d * py);
  return 1;
}
static void vis_compose(const double *m1, const double *m2, double *o) {   /* compose(m1, m2) */
  double r0 = m1[0] * m2[0] + m1[2] * m2[1], r1 = m1[1] * m2[0] + m1[3] * m2[1];
  double r2 = m1[0] * m2[2] + m1[2] * m2[3], r3 = m1[1] * m2[2] + m1[3] * m2[3];
  double r4 = m1[0] * m2[4] + m1[2] * m2[5] + m1[4], r5 = m1[1] * m2[4] + m1[3] * m2[5] + m1[5];
  o[0] = r0; o[1] = r1; o[2] = r2; o[3] = r3; o[4] = r4; o[5] = r5;
}

static double vis_run(dk_kernel *k, Rule *r) {
  uint32_t self = r->body, root = r->elem;   /* elem field carries the root view here */
  if (!k->vl_set || self >= k->nelems || k->elems[self].base == NONE) return 0;
  uint32_t b = xb_of(k, k->elems[self].base);   /* (its outputs: in its extension) */
  double dpr = k->dpr_cell != NONE && k->dpr_cell < k->ncells ? k->slots[k->dpr_cell] : 1;
  /* 3D anywhere on the chain: the host's walk owns this view */
  for (uint32_t n = self; n != NONE; n = k->elems[n].parent)
    if (VX(n, rotateX) != 0 || VX(n, rotateY) != 0 || VX(n, translateZ) != 0) { set_value(k, b + k->vl.visMode, 0); return 0; }
  /* rootTransform */
  double m[6] = { 1, 0, 0, 1, 0, 0 }, own[6], t[6];
  for (uint32_t n = self; n != NONE; ) {
    uint32_t p = k->elems[n].parent;
    if (vis_own(k, n, own)) { vis_compose(own, m, t); for (int i = 0; i < 6; i++) m[i] = t[i]; }
    double tr[6] = { 1, 0, 0, 1, VS(n, x), VS(n, y) };
    vis_compose(tr, m, t); for (int i = 0; i < 6; i++) m[i] = t[i];
    if (p == NONE) break;
    if (VX(p, scrollsOn) != 0 && VX(n, ignoreScroll) == 0) {
      double sc[6] = { 1, 0, 0, 1, -VX(p, scrollX), -VX(p, scrollY) };
      vis_compose(sc, m, t); for (int i = 0; i < 6; i++) m[i] = t[i];
    }
    n = p;
  }
  double scale = __builtin_sqrt(__builtin_fabs(m[0] * m[3] - m[1] * m[2]));
  /* hidden anywhere up the chain = off */
  int on = 1;
  for (uint32_t n = self; n != NONE; n = k->elems[n].parent) if (VS(n, visible) == 0) { on = 0; break; }
  double bx = 0, by = 0, bw = 0, bh = 0;
  if (on) {
    /* boxThrough(m, 0, 0, width, height) */
    double w = VS(self, width), h = VS(self, height);
    double minX = 1.0 / 0.0, minY = 1.0 / 0.0, maxX = -1.0 / 0.0, maxY = -1.0 / 0.0;
    const double px[4] = { 0, w, 0, w }, py[4] = { 0, 0, h, h };
    for (int i = 0; i < 4; i++) {
      double fx = m[0] * px[i] + m[2] * py[i] + m[4], fy = m[1] * px[i] + m[3] * py[i] + m[5];
      if (fx < minX) minX = fx; if (fx > maxX) maxX = fx;
      if (fy < minY) minY = fy; if (fy > maxY) maxY = fy;
    }
    bx = minX; by = minY; bw = maxX - minX; bh = maxY - minY;
    double rw = root < k->nelems ? VS(root, width) : 0, rh = root < k->nelems ? VS(root, height) : 0;
    double ix = bx > 0 ? bx : 0, iy = by > 0 ? by : 0;
    double iw = (bx + bw < rw ? bx + bw : rw) - ix, ih = (by + bh < rh ? by + bh : rh) - iy;
    if (iw <= 0 || ih <= 0) on = 0;
    else {
      double kk = scale == 0 ? 1 : scale;
      set_value(k, b + k->vl.visX, (ix - bx) / kk); set_value(k, b + k->vl.visY, (iy - by) / kk);
      set_value(k, b + k->vl.visW, iw / kk); set_value(k, b + k->vl.visH, ih / kk);
    }
  }
  if (!on) { set_value(k, b + k->vl.visX, 0); set_value(k, b + k->vl.visY, 0); set_value(k, b + k->vl.visW, 0); set_value(k, b + k->vl.visH, 0); }
  set_value(k, b + k->vl.onScreen, on ? 1 : 0);
  set_value(k, b + k->vl.apparentScale, scale * dpr);
  set_value(k, b + k->vl.visMode, 1);
  return 0;
}

/* The chain's read set: every slot the walk may read, on every ancestor. */
static int vis_link_chain(dk_kernel *k, uint32_t rule, uint32_t self, uint32_t root) {
  const uint32_t core[] = { k->vl.x, k->vl.y, k->vl.visible };
  const uint32_t ext[] = { k->vl.scale, k->vl.scaleX, k->vl.scaleY, k->vl.rotation, k->vl.skewX, k->vl.skewY,
                           k->vl.pivotX, k->vl.pivotY, k->vl.scrollX, k->vl.scrollY, k->vl.ignoreScroll, k->vl.scrollsOn, k->vl.rotateX, k->vl.rotateY, k->vl.translateZ };
  for (uint32_t n = self; n != NONE; n = k->elems[n].parent) {
    if (k->elems[n].base == NONE) break;
    int e = link_fields(k, rule, k->elems[n].base, core, 3, ext, sizeof ext / sizeof ext[0]); if (e != DK_OK) return e;
  }
  int e = link(k, rule, k->elems[self].base + k->vl.width); if (e != DK_OK) return e;
  e = link(k, rule, k->elems[self].base + k->vl.height); if (e != DK_OK) return e;
  if (root < k->nelems && k->elems[root].base != NONE) {
    e = link(k, rule, k->elems[root].base + k->vl.width); if (e != DK_OK) return e;
    e = link(k, rule, k->elems[root].base + k->vl.height); if (e != DK_OK) return e;
  }
  if (k->dpr_cell != NONE) { e = link(k, rule, k->dpr_cell); if (e != DK_OK) return e; }
  return DK_OK;
}

int32_t kernel_vis_add(dk_kernel *k, uint32_t view, uint32_t root_view) {
  if (!k->vl_set || view >= k->nelems) return DK_ERR_BAD;
  int32_t id = kernel_add_rule(k, -1, DK_VIS, 0, (const uint32_t *)0, 0, (const uint32_t *)0, 0, view);
  if (id < 0) return id;
  k->rules[id].elem = root_view;
  int e = vis_link_chain(k, (uint32_t)id, view, root_view);
  if (e != DK_OK) { kernel_dispose(k, (uint32_t)id); return e; }
  return id;
}

/* A host callback threw through a host-asked run: the pulls it unwound are over. */
void kernel_pull_unwound(dk_kernel *k) { k->pull_depth = 0; }

int kernel_vis_rewire(dk_kernel *k, uint32_t rule) {
  if (rule >= k->nrules || k->rules[rule].kind != DK_VIS || (k->rules[rule].state & ST_DEAD)) return DK_ERR_BAD;
  unlink_all(k, rule);
  return vis_link_chain(k, rule, k->rules[rule].body, k->rules[rule].elem);
}

/* ── auto-extent ────────────────────────────────────────────────────────── */
#define VB(base, field) (k->slots[(base) + k->vl.field])
/* A child word names a live block: one the cell table holds whole. A word the
 * host has not re-listed yet can outlive its child (a row discarded, its block
 * retired, inside the settle that re-lists at its close) — never read or
 * written through. */
static int block_ok(const dk_kernel *k, uint32_t base) {
  return base < k->ncells && k->ncells - base >= k->vl_span;
}

/* The child's own affine, by block base (vis_own by view id). */
static int own_affine(dk_kernel *k, uint32_t base, double m[6]) {
  uint32_t xb = xb_of(k, base);
  double sc = k->slots[xb + k->vl.scale], sx = k->slots[xb + k->vl.scaleX], sy = k->slots[xb + k->vl.scaleY], rot = k->slots[xb + k->vl.rotation], kx = k->slots[xb + k->vl.skewX], ky = k->slots[xb + k->vl.skewY];
  if (sc == 1 && sx == 1 && sy == 1 && rot == 0 && kx == 0 && ky == 0) return 0;
  double px = k->slots[xb + k->vl.pivotX], py = k->slots[xb + k->vl.pivotY];
  double SX = sc * sx, SY = sc * sy;
  double tkx = dk_tan((kx * 3.141592653589793) / 180), tky = dk_tan((ky * 3.141592653589793) / 180);
  double r = (rot * 3.141592653589793) / 180, cr = dk_cos(r), sr = dk_sin(r);
  double a0 = SX, b0 = tky * SX, c0 = tkx * SY, d0 = SY;
  double a = cr * a0 - sr * b0, b = sr * a0 + cr * b0;
  double c = cr * c0 - sr * d0, d = sr * c0 + cr * d0;
  m[0] = a; m[1] = b; m[2] = c; m[3] = d; m[4] = px - (a * px + c * py); m[5] = py - (b * px + d * py);
  return 1;
}

/* The words: [ list cell | NONE, inset cell | NONE, child base… ]; kept in the code arena at
 * (code0, capacity ncode), count in body; a longer list moves to a fresh
 * range of twice the size (geometric, so the arena's dead space stays bounded). */
static int extent_store(dk_kernel *k, uint32_t rule, const uint32_t *words, uint32_t n) {
  Rule *r = &k->rules[rule];
  if (n > r->ncode) {
    uint32_t cap = n * 2 > 8 ? n * 2 : 8;
    int32_t at = code_take(k, cap);
    if (at < 0) return at;
    code_give(k, r->code0, r->ncode);   /* the outgrown range, for the next list its size */
    r->code0 = (uint32_t)at; r->ncode = cap;
  }
  for (uint32_t i = 0; i < n; i++) k->code[r->code0 + i] = words[i];
  r->body = n;
  return DK_OK;
}
static int extent_link(dk_kernel *k, uint32_t rule) {
  Rule *r = &k->rules[rule];
  const uint32_t *w = &k->code[r->code0];
  uint32_t n = r->body;
  if (n == 0) return DK_OK;
  if (w[0] != NONE && w[0] < k->ncells) { int e = link(k, rule, w[0]); if (e != DK_OK) return e; }
  if (n > 1 && w[1] != NONE && w[1] < k->ncells) { int e = link(k, rule, w[1]); if (e != DK_OK) return e; }
  const uint32_t core[] = { k->vl.x, k->vl.y, k->vl.width, k->vl.height, k->vl.visible, k->vl.ignoreClip };
  const uint32_t ext[] = { k->vl.scale, k->vl.scaleX, k->vl.scaleY, k->vl.rotation, k->vl.skewX, k->vl.skewY, k->vl.pivotX, k->vl.pivotY, k->vl.rotateX, k->vl.rotateY, k->vl.translateZ };
  for (uint32_t i = 2; i < n; i++) {
    if (!block_ok(k, w[i])) continue;
    int e = link_fields(k, rule, w[i], core, 6, ext, sizeof ext / sizeof ext[0]); if (e != DK_OK) return e;
  }
  return DK_OK;
}
static int percent_owned(dk_kernel *k, uint32_t cell) {
  int32_t o = cell < k->ncells ? k->cell_owner[cell] : -1;
  return o >= 0 && (k->rules[o].flags & DK_PERCENT) != 0;
}
static double extent_run(dk_kernel *k, Rule *r) {
  const uint32_t *w = &k->code[r->code0];
  uint32_t n = r->body, axis = r->elem;
  double max = 0;
  for (uint32_t i = 2; i < n; i++) {
    uint32_t base = w[i];
    if (!block_ok(k, base)) continue;
    if (VB(base, visible) == 0 || VB(base, ignoreClip) != 0) continue;
    /* a size taken from this view's own is its output: never counted. A place
       taken from it (center, end, a percent) counts the child at its size, from
       the start — the view is as big as what it holds, and the child is then
       placed in that (view.ts extentOf) */
    if (percent_owned(k, base + (axis == 0 ? k->vl.width : k->vl.height))) continue;
    int placed = percent_owned(k, base + (axis == 0 ? k->vl.x : k->vl.y));
    if (VBX(base, rotateX) != 0 || VBX(base, rotateY) != 0 || VBX(base, translateZ) != 0) {
      /* out of the plane: the host's footprint3D — decline, leave the value */
      int32_t target = r->target;
      CALL_DECLINE(k, (uint32_t)(r - k->rules));
      return target >= 0 ? k->slots[target] : 0;   /* read after the call: the host may have grown the tables */
    }
    double wd = VB(base, width), ht = VB(base, height), lead = 0, ext = axis == 0 ? wd : ht;
    double m[6];
    if (own_affine(k, base, m)) {
      double minX = 1.0 / 0.0, minY = 1.0 / 0.0, maxX = -1.0 / 0.0, maxY = -1.0 / 0.0;
      const double px[4] = { 0, wd, 0, wd }, py[4] = { 0, 0, ht, ht };
      for (int c = 0; c < 4; c++) {
        double fx = m[0] * px[c] + m[2] * py[c] + m[4], fy = m[1] * px[c] + m[3] * py[c] + m[5];
        if (fx < minX) minX = fx; if (fx > maxX) maxX = fx;
        if (fy < minY) minY = fy; if (fy > maxY) maxY = fy;
      }
      lead = axis == 0 ? minX : minY; ext = axis == 0 ? maxX - minX : maxY - minY;
    }
    double e = (placed ? 0 : (axis == 0 ? VB(base, x) : VB(base, y)) + lead) + ext;
    if (e > max) max = e;
  }
  /* the container's own padding on this axis: children sit inside its content
     box, so the box is their extent plus both insets (view.ts extentOf) */
  if (n > 1 && w[1] != NONE && w[1] < k->ncells) max += k->slots[w[1]];
  return max;
}
int32_t kernel_extent_add(dk_kernel *k, uint32_t axis, uint32_t target, const uint32_t *words, uint32_t n) {
  if (!k->vl_set || target >= k->ncells || n < 2) return DK_ERR_BAD;
  int32_t id = kernel_add_rule(k, (int32_t)target, DK_EXTENT, DK_YIELDING, (const uint32_t *)0, 0, (const uint32_t *)0, 0, 0);
  if (id < 0) return id;
  k->rules[id].elem = axis; k->rules[id].code0 = 0; k->rules[id].ncode = 0;
  int e = extent_store(k, (uint32_t)id, words, n);
  if (e == DK_OK) e = extent_link(k, (uint32_t)id);
  if (e != DK_OK) { kernel_dispose(k, (uint32_t)id); return e; }
  return id;
}
int kernel_extent_rewire(dk_kernel *k, uint32_t rule, const uint32_t *words, uint32_t n) {
  if (rule >= k->nrules || k->rules[rule].kind != DK_EXTENT || (k->rules[rule].state & ST_DEAD) || n < 2) return DK_ERR_BAD;
  unlink_all(k, rule);
  int e = extent_store(k, rule, words, n);
  if (e != DK_OK) return e;
  return extent_link(k, rule);
}

/* ── stack layout ───────────────────────────────────────────────────────── */
/* The words: [ list cell | NONE, spacing cell | NONE, (aligned:) room size
 * cell | NONE, room padding cell | NONE, child word… ]; a child word is its
 * block base, with DK_LAYOUT_NOWRITE set when its slot is not the layout's to
 * write (an author owns it) — it still takes its place in the run. The rule's
 * `elem` holds the mode (kernel_layout_add). */
#define LAYOUT_AXIS(r)   ((r)->elem & 1u)
#define LAYOUT_ALIGN(r)  (((r)->elem >> 1) & 3u)
#define LAYOUT_REV(r)    (((r)->elem & DK_LAYOUT_REVERSIBLE) != 0)
/* where the reversal's three words start: after the two cross room cells when aligned */
#define LAYOUT_REVAT(r)  (LAYOUT_ALIGN(r) != DK_ALIGN_NONE ? 4u : 2u)
/* where the child words start: after the reversal's words when reversible */
#define LAYOUT_KIDS(r)   (LAYOUT_REVAT(r) + (LAYOUT_REV(r) ? 3u : 0u))
static int layout_link(dk_kernel *k, uint32_t rule) {
  Rule *r = &k->rules[rule];
  const uint32_t *w = &k->code[r->code0];
  uint32_t n = r->body, first = LAYOUT_KIDS(r);
  if (n < first) return DK_ERR_BAD;
  /* the list, the spacing and (aligned) the room the line aligns in */
  for (uint32_t i = 0; i < first; i++) if (w[i] != NONE && w[i] < k->ncells) { int e = link(k, rule, w[i]); if (e != DK_OK) return e; }
  /* what a child's footprint is made of — never its position, which the rule writes */
  const uint32_t core[] = { k->vl.width, k->vl.height, k->vl.visible };
  const uint32_t ext[] = { k->vl.scale, k->vl.scaleX, k->vl.scaleY, k->vl.rotation, k->vl.skewX, k->vl.skewY, k->vl.pivotX, k->vl.pivotY, k->vl.rotateX, k->vl.rotateY, k->vl.translateZ };
  for (uint32_t i = first; i < n; i++) {
    uint32_t base = w[i] & ~DK_LAYOUT_NOWRITE;
    if (!block_ok(k, base)) continue;
    int e = link_fields(k, rule, base, core, 3, ext, sizeof ext / sizeof ext[0]); if (e != DK_OK) return e;
  }
  return DK_OK;
}
/* A child's footprint — the box its own transform makes of it, in its parent's
 * coordinates: the lead (where it starts) and extent along each axis. */
typedef struct { double leadX, leadY, extX, extY; } Footprint;
static Footprint footprint_of(dk_kernel *k, uint32_t base) {
  double wd = VB(base, width), ht = VB(base, height), m[6];
  Footprint f = { 0, 0, wd, ht };
  if (own_affine(k, base, m)) {
    double minX = 1.0 / 0.0, minY = 1.0 / 0.0, maxX = -1.0 / 0.0, maxY = -1.0 / 0.0;
    const double px[4] = { 0, wd, 0, wd }, py[4] = { 0, 0, ht, ht };
    for (int c = 0; c < 4; c++) {
      double fx = m[0] * px[c] + m[2] * py[c] + m[4], fy = m[1] * px[c] + m[3] * py[c] + m[5];
      if (fx < minX) minX = fx; if (fx > maxX) maxX = fx;
      if (fy < minY) minY = fy; if (fy > maxY) maxY = fy;
    }
    f.leadX = minX; f.leadY = minY; f.extX = maxX - minX; f.extY = maxY - minY;
  }
  return f;
}
static int out_of_plane(dk_kernel *k, uint32_t base) {
  return VBX(base, rotateX) != 0 || VBX(base, rotateY) != 0 || VBX(base, translateZ) != 0;
}
static double cell_or(dk_kernel *k, uint32_t cell, double dflt) { return cell != NONE && cell < k->ncells ? k->slots[cell] : dflt; }

/* SimpleLayout's place() with nothing flexing. Along the flow: each child sits
 * at the run's position less its footprint's lead, and a visible child
 * advances the run by its footprint's extent and the spacing. Across it, when
 * aligned: the line is the widest visible child (and for center and end at
 * least the view's own cross room); each child is placed at the line's start,
 * its middle or its end, less its footprint's cross lead — place()'s `start`,
 * `center` and `end`. */
static double layout_run(dk_kernel *k, Rule *r) {
  const uint32_t *w = &k->code[r->code0];
  uint32_t n = r->body, axis = LAYOUT_AXIS(r), align = LAYOUT_ALIGN(r), first = LAYOUT_KIDS(r);
  double spacing = cell_or(k, n > 1 ? w[1] : NONE, 0);
  /* the line across the flow (aligned only) */
  double line = 0;
  if (align != DK_ALIGN_NONE) {
    for (uint32_t i = first; i < n; i++) {
      uint32_t base = w[i] & ~DK_LAYOUT_NOWRITE;
      if (!block_ok(k, base) || VB(base, visible) == 0) continue;
      /* (measured from these children, the view leaves out one sized from it, and so does the line:
         counted, the line would grow the view, and the view the line) */
      if (w[2] == NONE && percent_owned(k, base + (axis == 0 ? k->vl.height : k->vl.width))) continue;
      Footprint f = footprint_of(k, base);
      double ext = axis == 0 ? f.extY : f.extX;
      if (ext > line) line = ext;
    }
    if ((align == DK_ALIGN_CENTER || align == DK_ALIGN_END) && w[2] != NONE) {
      double room = cell_or(k, w[2], 0) - cell_or(k, w[3], 0);
      if (room > line) line = room;
    }
  }
  /* reversed: the run from its far end, each place mirrored within the view's own flow room, or
   * (a view sized by these children) within the run's length — known only after a first walk */
  int rev = 0; double extent = 0;
  if (LAYOUT_REV(r)) {
    uint32_t at = LAYOUT_REVAT(r);
    rev = cell_or(k, w[at], 0) != 0;
    if (rev && w[at + 1] != NONE) extent = cell_or(k, w[at + 1], 0) - cell_or(k, w[at + 2], 0);
    else if (rev) {
      double run = 0; int any = 0;
      for (uint32_t i = first; i < n; i++) {
        uint32_t base = w[i] & ~DK_LAYOUT_NOWRITE;
        if (!block_ok(k, base) || VB(base, visible) == 0) continue;
        Footprint f = footprint_of(k, base);
        run += (axis == 0 ? f.extX : f.extY) + spacing; any = 1;
      }
      extent = any ? run - spacing : 0;
    }
    if (extent < 0) extent = 0;
  }
  double pos = 0;
  for (uint32_t i = first; i < n; i++) {
    uint32_t word = w[i], base = word & ~DK_LAYOUT_NOWRITE;
    if (!block_ok(k, base)) continue;
    if (out_of_plane(k, base)) {
      CALL_DECLINE(k, (uint32_t)(r - k->rules));   /* out of the plane: the host's footprint3D */
      return 0;
    }
    Footprint f = footprint_of(k, base);
    double lead = axis == 0 ? f.leadX : f.leadY, ext = axis == 0 ? f.extX : f.extY;
    if (!(word & DK_LAYOUT_NOWRITE)) {
      set_value(k, base + (axis == 0 ? k->vl.x : k->vl.y), rev ? extent - pos - ext - lead : pos - lead);
      if (align != DK_ALIGN_NONE) {
        double cext = axis == 0 ? f.extY : f.extX, clead = axis == 0 ? f.leadY : f.leadX;
        /* (one sized from the view, left out of the line, may be longer than it: it starts where the line does) */
        double band = cext > line && VB(base, visible) != 0 ? cext : line;
        double off = align == DK_ALIGN_CENTER ? (band - cext) / 2 : align == DK_ALIGN_END ? band - cext : 0;
        set_value(k, base + (axis == 0 ? k->vl.y : k->vl.x), off - clead);
      }
    }
    if (VB(base, visible) != 0) pos += ext + spacing;
  }
  return 0;
}
int32_t kernel_layout_add(dk_kernel *k, uint32_t mode, const uint32_t *words, uint32_t n) {
  uint32_t align = (mode >> 1) & 3u;
  if (!k->vl_set || mode > (1u | (3u << 1) | DK_LAYOUT_REVERSIBLE)
      || n < (align != DK_ALIGN_NONE ? 4u : 2u) + ((mode & DK_LAYOUT_REVERSIBLE) ? 3u : 0u)) return DK_ERR_BAD;
  int32_t id = kernel_add_rule(k, -1, DK_LAYOUT, 0, (const uint32_t *)0, 0, (const uint32_t *)0, 0, 0);
  if (id < 0) return id;
  k->rules[id].elem = mode; k->rules[id].code0 = 0; k->rules[id].ncode = 0;
  int e = extent_store(k, (uint32_t)id, words, n);
  if (e == DK_OK) e = layout_link(k, (uint32_t)id);
  if (e != DK_OK) { kernel_dispose(k, (uint32_t)id); return e; }
  return id;
}

int kernel_layout_rewire(dk_kernel *k, uint32_t rule, const uint32_t *words, uint32_t n) {
  if (rule >= k->nrules || k->rules[rule].kind != DK_LAYOUT || (k->rules[rule].state & ST_DEAD) || n < LAYOUT_KIDS(&k->rules[rule])) return DK_ERR_BAD;
  unlink_all(k, rule);
  int e = extent_store(k, rule, words, n);
  if (e != DK_OK) return e;
  return layout_link(k, rule);
}

int32_t kernel_add_code(dk_kernel *k, const uint32_t *words, uint32_t n) {
  int32_t off = code_take(k, n);
  if (off < 0) return off;
  for (uint32_t i = 0; i < n; i++) k->code[(uint32_t)off + i] = words[i];
  return off;
}
int32_t kernel_add_const(dk_kernel *k, double v) {
  if (k->const_free != NONE) {
    uint32_t i = k->const_free;
    k->const_free = (uint32_t)k->consts[i]; k->free_consts--;
    k->consts[i] = v;
    return (int32_t)i;
  }
  if (k->nconsts >= k->const_cap) return DK_ERR_FULL;
  k->consts[k->nconsts] = v;
  return (int32_t)k->nconsts++;
}
