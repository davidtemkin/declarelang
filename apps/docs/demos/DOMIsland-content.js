// The web content docs demo DOMIsland.declare shows: a button that takes the hue the island
// provides and exposes how often it was pressed.
export function mount(box, island) {
  const button = document.createElement("button");
  button.textContent = "press";
  button.style.cssText = "width:100%;height:100%;border:0;border-radius:8px;font:600 18px system-ui;color:#fff;cursor:pointer";
  box.append(button);
  let presses = 0;
  island.watchProvided("hue", (h) => { button.style.background = `hsl(${h} 60% 45%)`; });
  button.onclick = () => island.expose("presses", ++presses);
}
