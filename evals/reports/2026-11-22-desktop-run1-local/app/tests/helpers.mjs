// Shared by the desktop's check scripts: reading the window records, finding a
// window's view path, pressing at a point in a view.
export const recs = (page) => page.evaluate(() => window.__declare.find("app").desk.value.wins.map((w) => ({ ...w })));
export const front = (page) => page.evaluate(() => window.__declare.find("app").desk.front);
export const pathOf = (page, id) => page.evaluate((id) => "app.winLayer." + window.__declare.find("app").desk.value.wins.findIndex((w) => w.id == id), id);
export const frontPath = async (page) => pathOf(page, await front(page));
export const titleOf = (page, id) => page.evaluate((id) => { const d = window.__declare.find("app").desk; return d.titleOf(d.byId(id)); }, id);
export const boxOf = (page, path) => page.evaluate((path) => { const v = window.__declare.find(path); const o = v.rootOrigin(); return { x: o.x, y: o.y, w: v.width, h: v.height }; }, path);
export const shot = (page, name) => page.screenshot({ path: `/tmp/dtest/${name}.png` });
