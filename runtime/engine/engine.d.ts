/* tslint:disable */
/* eslint-disable */

export class Engine {
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Register a font file's faces. Returns the family names it added, one per line.
     */
    add_font(bytes: Uint8Array): string;
    /**
     * Keep a decoded image (straight-alpha RGBA, `width` × `height`) under `handle`.
     */
    add_image(handle: number, width: number, height: number, rgba: Uint8Array): void;
    /**
     * A decoded image, as image `handle`: copied from its bitmap on the GPU into a texture
     * kept for it, as a video's frame is (no pixels read back). False when it cannot be
     * (no GPU, or larger than a texture can be): the caller hands over its pixels instead.
     */
    add_image_bitmap(handle: number, bitmap: ImageBitmap): boolean;
    /**
     * Attach the GPU this engine draws with.
     */
    attach(gpu: Gpu): void;
    /**
     * Clear the scene for a new frame.
     */
    begin(): void;
    cache_drop(id: number): void;
    /**
     * How many shaped lines are cached (diagnostics).
     */
    cached_lines(): number;
    /**
     * Canvas2D's `drawImage`: the source rectangle (image pixels) of a loaded image into
     * the destination rectangle, under `m`, faded by `alpha`; quality 0 is nearest-pixel.
     */
    draw_image_rect(m: Float64Array, handle: number, sx: number, sy: number, sw: number, sh: number, dx: number, dy: number, dw: number, dh: number, quality: number, alpha: number): void;
    /**
     * Layer `id`'s image over the rect x y w h under `m`, into whatever is being made (a
     * drawing's picture: a filtered op's layer). Command 15's twin, for direct callers.
     */
    draw_layer(m: Float64Array, id: number, x: number, y: number, w: number, h: number): void;
    drop_image(handle: number): void;
    drop_shape(id: number): void;
    /**
     * A rounded box filled with a colour (`rgba` is 0xRRGGBBAA).
     */
    fill_box(m: Float64Array, x: number, y: number, w: number, h: number, r: Float64Array, rgba: number): void;
    /**
     * A rounded box filled with a gradient. `kind` 0 linear (CSS angle in degrees, the
     * line through the box's centre), 1 radial (centre cx, cy as fractions of the box,
     * radius r as a fraction of the farthest corner), 2 conic (from `angle`). `stops`
     * is offset, rgba pairs.
     */
    fill_box_gradient(m: Float64Array, x: number, y: number, w: number, h: number, r: Float64Array, kind: number, angle: number, cx: number, cy: number, radius: number, stops: Float64Array): void;
    /**
     * Fill a path (see `path`) with a brush (see `brush`), the brush placed by `bt`.
     */
    fill_path(m: Float64Array, d: Float64Array, even_odd: boolean, b: Float64Array, bt: Float64Array): void;
    /**
     * Lay cache `id` over the region, or (over = false) put it there; false if it is not kept at this size.
     */
    frame_blit(id: number, over: boolean): boolean;
    /**
     * Keep the frame's region as it stands as cache `id`.
     */
    frame_keep(id: number): void;
    /**
     * Keep the next Vello pass as cache `id` too.
     */
    frame_keep_next(id: number): void;
    /**
     * A Vello pass: these commands (device space) over the region, laid over what is there.
     */
    frame_pass(cmds: Float64Array): void;
    /**
     * Show the frame; `frame` names it for `gpu_done`.
     */
    frame_present(frame: number): void;
    /**
     * A filled rounded rectangle over the frame (device pixels; rgba 0xRRGGBBAA), inside the clip.
     */
    frame_rrect(x0: number, y0: number, x1: number, y1: number, radius: number, rgba: number, cx0: number, cy0: number, cx1: number, cy1: number): void;
    /**
     * The frame as it stands over the device rect, kept at `scale` as the shared backdrop.
     */
    frame_snapshot(x: number, y: number, w: number, h: number, scale: number): void;
    /**
     * Start a frame over the device region (x, y, w, h) of the kept frame (the whole of it
     * for a whole frame), over `base`.
     */
    frame_start(x: number, y: number, w: number, h: number, base: number): void;
    /**
     * Tile `id` over the device rect (dx, dy, dw, dh), inside the device clip (x0 y0 x1 y1).
     */
    frame_tile(id: number, dx: number, dy: number, dw: number, dh: number, x0: number, y0: number, x1: number, y1: number): void;
    /**
     * The handles' generation: when it moves, every handle `line` gave is gone.
     */
    generation(): number;
    /**
     * The frames the GPU has finished since the last call: frame, time (performance.now
     * in this worker), in pairs.
     */
    gpu_done(): Float64Array;
    /**
     * The stages timed since the last call (`set_timing_detail`): a line each, name, GPU
     * milliseconds and spans, tab-separated, the largest first.
     */
    gpu_stages(): string;
    /**
     * The frames timed on the GPU since the last call (timestamp queries): frame,
     * milliseconds, in pairs. Empty where the adapter has no timestamps.
     */
    gpu_times(): Float64Array;
    /**
     * A pointer event, before the program hears it: true when the scrollbar took it.
     */
    host_bar_pointer(kind: string, x: number, y: number, pointer: string): boolean;
    /**
     * A finger is dragging a scrollbar (the touch session stands down).
     */
    host_bar_scrubbing(): boolean;
    /**
     * A commit: the ops (JSON) and `n` geometry records [seq, id, x, y, w, h] (MacHost.commitGeom).
     */
    host_commit(json: string, geoms: Float64Array, n: number): void;
    /**
     * Something changed that a frame must show.
     */
    host_dirty(): boolean;
    /**
     * The page shows a DOM field over field `id` (on), or took it away.
     */
    host_field_shown(id: number, on: boolean): void;
    host_fonts_changed(): void;
    host_has_facts(): boolean;
    host_image_landed(handle: number): void;
    host_image_size(handle: number, w: number, h: number): void;
    /**
     * Start the host for a page of `width` × `height` at `dpr`. `flags`: cull, damage,
     * layers, census, nosharpen, nofrost, imgq (-1: by the view), noclip.
     */
    host_init(flags: Float64Array, width: number, height: number, dpr: number, time_origin: number): void;
    /**
     * The earliest input not yet answered by a frame (its page timestamp), unless one is held.
     */
    host_input(ts: number): void;
    /**
     * The page scrolled the window to `y`.
     */
    host_page_scroll(y: number): void;
    /**
     * Draw a frame if anything changed.
     */
    host_paint(): void;
    host_pane_at(x: number, y: number): number;
    /**
     * A view's drawing was recorded: its reach (x y w h pad; empty when unknown).
     */
    host_picture_made(id: number, b: Float64Array): void;
    /**
     * Diagnostic: nodes by text, or `#id`'s subtree (JSON).
     */
    host_probe(text: string): string;
    /**
     * A wheel stream over this scroller went quiet.
     */
    host_quiet(id: number): void;
    host_resize(width: number, height: number, dpr: number): void;
    host_scroll_info(id: number): Float64Array;
    /**
     * The pane a touch would scroll at a page point (-1: none).
     * The page scrolls the window for the root (a whole-page app).
     */
    host_set_page_native(on: boolean): void;
    host_set_projection(id: number, h9: Float64Array): void;
    /**
     * Frames, frame times, census and counts for the timing rig (JSON); `clear` starts anew.
     */
    host_stats(clear: boolean): string;
    /**
     * The scroll facts the runtime hears (JSON rows), "" when none.
     */
    host_take_facts(): string;
    /**
     * What the page must do (JSON rows), "" when nothing.
     */
    host_take_shell(): string;
    /**
     * What the platform is asked for since the last call: 1 a tick (glides), 2 a frame at the
     * next tick (drawings to sharpen).
     */
    host_take_wants(): number;
    host_text_answer(json: string): void;
    /**
     * The Texts to lay out before the next frame (JSON rows), "" when none.
     */
    host_text_wanted(): string;
    /**
     * The views out of their plane, whose projections the next frame needs.
     */
    host_three(): Uint32Array;
    /**
     * Step the glides: true while any is left.
     */
    host_tick(): boolean;
    host_touch_apply(id: number, ox: number, oy: number, over_x: number, over_y: number): void;
    /**
     * Views that take a finger, added and removed.
     */
    host_touch_claims(add: Float64Array, remove: Float64Array): void;
    host_touch_end(id: number): void;
    host_touch_live(id: number): void;
    host_touch_start(id: number): void;
    /**
     * A wheel: [0] nothing took it, [1] a claimant hears it, [2, owners…] a scroller took it.
     */
    host_wheel(x: number, y: number, dx: number, dy: number, pinch: boolean, notch: boolean): Float64Array;
    /**
     * A line's ink above and below its baseline: [ascent, descent]. Read from the glyphs'
     * outlines, so asked for only where it is wanted (a cap or x height).
     */
    ink(families: string, size: number, weight: number, italic: boolean, spacing: number, text: string): Float32Array;
    /**
     * Render commands `cmds` (moved by (-ox, -oy), then scaled by `scale`) into a texture
     * of their own, w×h times `scale`, run `passes` over it (layers.rs; lengths already in
     * its texels), and keep the result as layer `id`'s image, which command 15 draws over
     * the w×h rect. A layer that is blurred whole is made small and drawn stretched: what
     * a wide blur leaves has no detail to lose. Rendered now, ahead of the frame using it.
     */
    layer(id: number, cmds: Float64Array, ox: number, oy: number, w: number, h: number, passes: Float64Array, scale: number): void;
    /**
     * Forget layer `id`'s image.
     */
    layer_drop(id: number): void;
    /**
     * Layer `id` from the device rect (x, y, w, h) of the frame's snapshot, through
     * `passes` (in the snapshot's texels). False when there is no snapshot.
     */
    layer_from_snapshot(id: number, x: number, y: number, w: number, h: number, passes: Float64Array): boolean;
    /**
     * Gather the layers asked for from here to `layers_end`, to make them together.
     */
    layers_begin(): void;
    /**
     * Make the layers gathered since `layers_begin`. Those that are one picture each
     * (command 6) are laid on shelves in one texture and rendered by one plan — a Vello batch
     * for all of them rather than one each — then each is copied out and run through its
     * passes; any other is made alone.
     */
    layers_end(): void;
    /**
     * A shaped line's handle, for `run`'s text commands. Valid until `generation` changes.
     */
    line(families: string, size: number, weight: number, italic: boolean, spacing: number, text: string): number;
    /**
     * A shaped line's advance width.
     */
    line_width(h: number): number;
    /**
     * The runtime's measurer: [width, fontAscent, fontDescent, inkAscent, inkDescent] in px.
     */
    measure(families: string, size: number, weight: number, italic: boolean, spacing: number, text: string): Float32Array;
    constructor();
    /**
     * What the painter did since the last call (paint.rs Counts), in its order; `clear` starts anew.
     */
    paint_counts(clear: boolean): Float64Array;
    /**
     * Start encoding drawing `id`: the calls that follow, until `picture_end`, make it.
     */
    picture_begin(id: number): void;
    /**
     * Place drawing `id` in the frame under transform `m`.
     */
    picture_draw(m: Float64Array, id: number): void;
    picture_drop(id: number): void;
    picture_end(): void;
    pop(): void;
    /**
     * Open a layer: what is drawn until `pop` is clipped to the rounded box and faded by
     * `alpha`. A layer with no clip passes `w` < 0.
     */
    push(m: Float64Array, alpha: number, x: number, y: number, w: number, h: number, r: Float64Array): void;
    /**
     * Open a layer that composites what is drawn until `pop` onto what is beneath it by
     * Canvas2D's `globalCompositeOperation` `mode` (drawing.ts COMPOSITE numbers the
     * names); unclipped. Mode 0 (source-over) is the plain group a drawing that composites
     * is isolated in, so its operators act on its own marks only.
     */
    push_blend(mode: number): void;
    /**
     * Clip what follows, until `pop`, to a path.
     */
    push_clip_path(m: Float64Array, d: Float64Array, even_odd: boolean): void;
    /**
     * Rasterize the scene and present it, over `base` (0xRRGGBBAA). `frame` names the
     * frame for `gpu_done`.
     */
    render(base: number, frame: number): void;
    /**
     * Render only the region (x, y, w, h) of the frame — the commands having been run with
     * `set_offset(x, y)` — and present the kept frame.
     */
    render_region(base: number, frame: number, x: number, y: number, w: number, h: number): void;
    /**
     * The drawing surface's size in device pixels changed.
     */
    resize(width: number, height: number): void;
    /**
     * Encode a frame's commands into the scene — one call for the whole frame. Each command
     * is a code followed by its numbers; every drawing command carries its transform (6).
     *   0 fill box        m x y w h r4 rgba
     *   1 gradient box    m x y w h r4 kind angle cx cy radius n stops(2n)
     *   2 border          m x y w h r4 width rgba
     *   3 shadow          m x y w h radius blur rgba
     *   4 layer           m alpha x y w h r4        (w < 0: no clip)
     *   5 pop
     *   6 picture         m id
     *   7 text            m handle x baseline rgba
     *   8 gradient text   m handle x baseline bx by bw bh angle n stops(2n)
     *   9 fill path       m evenodd n path(n) b brush(b)
     *  10 clip path       m evenodd n path(n)
     *  11 image           m handle dx dy dw dh crop(0/1) boxW boxH quality(0 low/nearest, 1 medium, 2 high) tint(rgba, 0 = none)
     *  16 sides           m x y w h r4 top right bottom left rgba   (a border whose sides differ in width)
     *  17 kept mark       m key generation length  … 18 its end (paint.rs Kept)
     *  19 group key       m view generation x0 y0 x1 y1   (the group next: paint.rs KeptGroup; the
     *                     rect a moving layer draws in, device pixels)
     */
    run(c: Float64Array): void;
    /**
     * Keep what an unchanged subtree draws between frames — its commands (the host) and its
     * plan (the painter) — the default; off (`&nokeep`) each is made every frame.
     */
    set_keep(on: boolean): void;
    /**
     * Keep subtrees' plans only (the host still keeps their walks): `&nokeepplans`, to tell
     * the two apart.
     */
    set_keep_plans(on: boolean): void;
    /**
     * Moving drawings laid from their last raster (the default), or rastered exactly at
     * every place and scale, at most 512 pixels (`&oldsprites`).
     */
    set_moving_sprites(on: boolean): void;
    /**
     * Where the next `run` draws from: its commands are moved by (-x, -y), so a region's
     * corner lands at the origin of a partial render. (0, 0) for a whole frame.
     */
    set_offset(x: number, y: number): void;
    /**
     * Draw ordinary content as quads (the default), or every command with Vello.
     */
    set_quads(on: boolean): void;
    /**
     * A view's shape clip from SVG path data in its own space; false when it does not parse.
     */
    set_shape(id: number, d: string): boolean;
    /**
     * Time frames on the GPU (`&timing`, when the adapter can), or not: off by default, as
     * reading the timestamps back costs the GPU process about 0.3 ms a frame.
     */
    set_timing(on: boolean): void;
    /**
     * Time each stage of a frame on the GPU too (timing.rs; `gpu_stages`).
     */
    set_timing_detail(on: boolean): void;
    /**
     * A box shadow: the box's rounded rectangle offset and blurred (`blur` is the CSS
     * blur radius; the Gaussian's deviation is half of it).
     */
    shadow(m: Float64Array, x: number, y: number, w: number, h: number, radius: number, blur: number, rgba: number): void;
    /**
     * Render commands `cmds` (moved by (-ox, -oy), scaled by `scale`) as the frame's shared
     * backdrop: several frosted views that nothing drawn between them overlaps read their
     * backdrop from one render, not one each (host.ts paintBackdrop decides).
     */
    snapshot(cmds: Float64Array, ox: number, oy: number, w: number, h: number, scale: number): void;
    /**
     * A border drawn inside the box's edge (CSS border-box semantics).
     */
    stroke_box(m: Float64Array, x: number, y: number, w: number, h: number, r: Float64Array, width: number, rgba: number): void;
    /**
     * Stroke a path. `cap` 0 butt 1 round 2 square; `join` 0 miter 1 round 2 bevel.
     */
    stroke_path(m: Float64Array, d: Float64Array, width: number, cap: number, join: number, miter: number, dash: Float64Array, dash_offset: number, b: Float64Array, bt: Float64Array): void;
    /**
     * The drawings laid from another raster (moving) since the last call, once each: the host
     * draws their area again, so that held still they are rastered exactly.
     */
    take_sampled(): Uint32Array;
    /**
     * A line of text, its start at (x, baseline) in the transform's space.
     */
    text(m: Float64Array, families: string, size: number, weight: number, italic: boolean, spacing: number, text: string, x: number, baseline: number, rgba: number): void;
    /**
     * A line of text in a drawing, filled with a brush (see `brush`).
     */
    text_brush(m: Float64Array, families: string, size: number, weight: number, italic: boolean, spacing: number, text: string, x: number, baseline: number, b: Float64Array): void;
    /**
     * A line of text filled with a linear gradient laid over the box (x, y, w, h) — Text's
     * gradient `textFill`.
     */
    text_gradient(m: Float64Array, families: string, size: number, weight: number, italic: boolean, spacing: number, text: string, x: number, baseline: number, bx: number, by: number, bw: number, bh: number, angle: number, stops: Float64Array): void;
    /**
     * A line of text in a drawing, its glyphs stroked with a brush (Canvas2D's strokeText):
     * the stroke as `stroke_path` takes it.
     */
    text_stroke_brush(m: Float64Array, families: string, size: number, weight: number, italic: boolean, spacing: number, text: string, x: number, baseline: number, width: number, cap: number, join: number, miter: number, dash: Float64Array, dash_offset: number, b: Float64Array): void;
    /**
     * The engine's textures, in MB, by holder: the frame (target and scratch), the backdrop
     * snapshot, the pool, scroll tiles, scroll caches, layers' results, bitmaps, large
     * drawings, kept groups, the quads' atlas, sprites and images; then how many kept groups.
     */
    texture_bytes(): Float64Array;
    /**
     * A scroller's tile: commands (moved by (-ox, -oy)) into a w×h texture of its own.
     */
    tile(id: number, cmds: Float64Array, ox: number, oy: number, w: number, h: number): void;
    tile_drop(id: number): void;
    /**
     * Draw part of kept tile `id` again: the area (x, y, w, h) of it, from commands in the
     * same space as `tile`'s. False when the tile is not there or the area is larger than the
     * scratch (the caller draws the whole tile).
     */
    tile_patch(id: number, cmds: Float64Array, ox: number, oy: number, x: number, y: number, w: number, h: number): boolean;
    /**
     * A video's current frame, as image `handle`: copied on the GPU into a texture kept for
     * it (registered with the renderer, as a layer's is), which command 11 draws like any
     * image. The texture follows the frame's size.
     */
    video_frame(handle: number, frame: ImageBitmap): void;
    /**
     * The advance width of a line (a drawing's textAlign).
     */
    width(families: string, size: number, weight: number, italic: boolean, spacing: number, text: string): number;
}

/**
 * The GPU side: a WebGPU device drawing into an OffscreenCanvas.
 */
export class Gpu {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
}

/**
 * Make the GPU for an OffscreenCanvas of `width` × `height` device pixels.
 */
export function create_gpu(canvas: OffscreenCanvas, width: number, height: number): Promise<Gpu>;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_engine_free: (a: number, b: number) => void;
    readonly __wbg_gpu_free: (a: number, b: number) => void;
    readonly create_gpu: (a: number, b: number, c: number) => number;
    readonly engine_add_font: (a: number, b: number, c: number, d: number) => void;
    readonly engine_add_image: (a: number, b: number, c: number, d: number, e: number, f: number) => void;
    readonly engine_add_image_bitmap: (a: number, b: number, c: number) => number;
    readonly engine_attach: (a: number, b: number) => void;
    readonly engine_begin: (a: number) => void;
    readonly engine_cache_drop: (a: number, b: number) => void;
    readonly engine_cached_lines: (a: number) => number;
    readonly engine_draw_image_rect: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number) => void;
    readonly engine_draw_layer: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => void;
    readonly engine_drop_image: (a: number, b: number) => void;
    readonly engine_drop_shape: (a: number, b: number) => void;
    readonly engine_fill_box: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number) => void;
    readonly engine_fill_box_gradient: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number, o: number, p: number) => void;
    readonly engine_fill_path: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number) => void;
    readonly engine_frame_blit: (a: number, b: number, c: number) => number;
    readonly engine_frame_keep: (a: number, b: number) => void;
    readonly engine_frame_keep_next: (a: number, b: number) => void;
    readonly engine_frame_pass: (a: number, b: number, c: number, d: number) => void;
    readonly engine_frame_present: (a: number, b: number, c: number) => void;
    readonly engine_frame_rrect: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number) => void;
    readonly engine_frame_snapshot: (a: number, b: number, c: number, d: number, e: number, f: number) => void;
    readonly engine_frame_start: (a: number, b: number, c: number, d: number, e: number, f: number) => void;
    readonly engine_frame_tile: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number) => void;
    readonly engine_generation: (a: number) => number;
    readonly engine_gpu_done: (a: number, b: number) => void;
    readonly engine_gpu_stages: (a: number, b: number) => void;
    readonly engine_gpu_times: (a: number, b: number) => void;
    readonly engine_host_bar_pointer: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => number;
    readonly engine_host_bar_scrubbing: (a: number) => number;
    readonly engine_host_commit: (a: number, b: number, c: number, d: number, e: number, f: number) => void;
    readonly engine_host_dirty: (a: number) => number;
    readonly engine_host_field_shown: (a: number, b: number, c: number) => void;
    readonly engine_host_fonts_changed: (a: number) => void;
    readonly engine_host_has_facts: (a: number) => number;
    readonly engine_host_image_landed: (a: number, b: number) => void;
    readonly engine_host_image_size: (a: number, b: number, c: number, d: number) => void;
    readonly engine_host_init: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => void;
    readonly engine_host_input: (a: number, b: number) => void;
    readonly engine_host_page_scroll: (a: number, b: number) => void;
    readonly engine_host_paint: (a: number) => void;
    readonly engine_host_pane_at: (a: number, b: number, c: number) => number;
    readonly engine_host_picture_made: (a: number, b: number, c: number, d: number) => void;
    readonly engine_host_probe: (a: number, b: number, c: number, d: number) => void;
    readonly engine_host_quiet: (a: number, b: number) => void;
    readonly engine_host_resize: (a: number, b: number, c: number, d: number) => void;
    readonly engine_host_scroll_info: (a: number, b: number, c: number) => void;
    readonly engine_host_set_page_native: (a: number, b: number) => void;
    readonly engine_host_set_projection: (a: number, b: number, c: number, d: number) => void;
    readonly engine_host_stats: (a: number, b: number, c: number) => void;
    readonly engine_host_take_facts: (a: number, b: number) => void;
    readonly engine_host_take_shell: (a: number, b: number) => void;
    readonly engine_host_take_wants: (a: number) => number;
    readonly engine_host_text_answer: (a: number, b: number, c: number) => void;
    readonly engine_host_text_wanted: (a: number, b: number) => void;
    readonly engine_host_three: (a: number, b: number) => void;
    readonly engine_host_tick: (a: number) => number;
    readonly engine_host_touch_apply: (a: number, b: number, c: number, d: number, e: number, f: number) => void;
    readonly engine_host_touch_claims: (a: number, b: number, c: number, d: number, e: number) => void;
    readonly engine_host_touch_end: (a: number, b: number) => void;
    readonly engine_host_touch_live: (a: number, b: number) => void;
    readonly engine_host_touch_start: (a: number, b: number) => void;
    readonly engine_host_wheel: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => void;
    readonly engine_ink: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number) => void;
    readonly engine_layer: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number) => void;
    readonly engine_layer_drop: (a: number, b: number) => void;
    readonly engine_layer_from_snapshot: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => number;
    readonly engine_layers_begin: (a: number) => void;
    readonly engine_layers_end: (a: number, b: number) => void;
    readonly engine_line: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => number;
    readonly engine_line_width: (a: number, b: number) => number;
    readonly engine_measure: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number) => void;
    readonly engine_new: () => number;
    readonly engine_paint_counts: (a: number, b: number, c: number) => void;
    readonly engine_picture_begin: (a: number, b: number) => void;
    readonly engine_picture_draw: (a: number, b: number, c: number, d: number) => void;
    readonly engine_picture_drop: (a: number, b: number) => void;
    readonly engine_picture_end: (a: number) => void;
    readonly engine_pop: (a: number) => void;
    readonly engine_push: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number) => void;
    readonly engine_push_blend: (a: number, b: number) => void;
    readonly engine_push_clip_path: (a: number, b: number, c: number, d: number, e: number, f: number) => void;
    readonly engine_render: (a: number, b: number, c: number, d: number) => void;
    readonly engine_render_region: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => void;
    readonly engine_resize: (a: number, b: number, c: number) => void;
    readonly engine_run: (a: number, b: number, c: number) => void;
    readonly engine_set_keep: (a: number, b: number) => void;
    readonly engine_set_keep_plans: (a: number, b: number) => void;
    readonly engine_set_moving_sprites: (a: number, b: number) => void;
    readonly engine_set_offset: (a: number, b: number, c: number) => void;
    readonly engine_set_quads: (a: number, b: number) => void;
    readonly engine_set_shape: (a: number, b: number, c: number, d: number) => number;
    readonly engine_set_timing: (a: number, b: number) => void;
    readonly engine_set_timing_detail: (a: number, b: number) => void;
    readonly engine_shadow: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number) => void;
    readonly engine_snapshot: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => void;
    readonly engine_stroke_box: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number) => void;
    readonly engine_stroke_path: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number, o: number, p: number) => void;
    readonly engine_take_sampled: (a: number, b: number) => void;
    readonly engine_text: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number) => void;
    readonly engine_text_brush: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number, o: number) => void;
    readonly engine_text_gradient: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number, o: number, p: number, q: number, r: number, s: number, t: number) => void;
    readonly engine_text_stroke_brush: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number, o: number, p: number, q: number, r: number, s: number, t: number, u: number, v: number) => void;
    readonly engine_texture_bytes: (a: number, b: number) => void;
    readonly engine_tile: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => void;
    readonly engine_tile_drop: (a: number, b: number) => void;
    readonly engine_tile_patch: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number) => void;
    readonly engine_video_frame: (a: number, b: number, c: number) => void;
    readonly engine_width: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => number;
    readonly __wasm_bindgen_func_elem_1843: (a: number, b: number, c: number, d: number) => void;
    readonly __wasm_bindgen_func_elem_1843_111: (a: number, b: number, c: number, d: number) => void;
    readonly __wasm_bindgen_func_elem_1843_112: (a: number, b: number, c: number, d: number) => void;
    readonly __wasm_bindgen_func_elem_1843_113: (a: number, b: number, c: number, d: number) => void;
    readonly __wasm_bindgen_func_elem_2157: (a: number, b: number, c: number, d: number) => void;
    readonly __wbindgen_export: (a: number, b: number) => number;
    readonly __wbindgen_export2: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_export3: (a: number) => void;
    readonly __wbindgen_export4: (a: number, b: number) => void;
    readonly __wbindgen_add_to_stack_pointer: (a: number) => number;
    readonly __wbindgen_export5: (a: number, b: number, c: number) => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
