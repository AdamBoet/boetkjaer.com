// The launch splash (logo and animation in public/sw.js), from the app's side.

// Installs /sw.js, which shows the splash on phones. The same worker handles
// push notifications.
export function registerSplash() {
  if (!("serviceWorker" in navigator) || !location.pathname.startsWith("/lab")) return;
  navigator.serviceWorker.register("/sw.js").catch(() => {});
}

// Inline script at the top of <body>: if the page was opened by the splash, the
// logo is on top of it from the very first frame. In a shadow root, so its
// styles and the app's don't mix. Removed after 10 s if the app never starts.
export const SPLASH_COVER = `(function () {
  try {
    var saved = JSON.parse(sessionStorage.getItem("splash"));
    sessionStorage.removeItem("splash");
    if (!saved || Date.now() - saved.at > 15000) return;
    var root = document.documentElement, cover = document.createElement("div");
    cover.id = "splash";
    cover.style.cssText = "position:fixed;inset:0;z-index:2147483647";
    cover.attachShadow({ mode: "open" }).innerHTML = "<style>" + saved.css + "</style><div class='screen wait'>" + saved.html + "</div>";
    root.style.backgroundColor = "#0a0a0a";
    root.appendChild(cover);
    setTimeout(function () { cover.remove(); root.style.backgroundColor = ""; }, 10000);
  } catch (e) {}
})()`;

const nextFrame = () => new Promise((done) => requestAnimationFrame(done));

// Called once the app is running: plays the ending that belongs to the logo and
// takes the splash away.
export async function openSplash() {
  const cover = document.getElementById("splash");
  const screen = cover?.shadowRoot?.querySelector<HTMLElement>(".screen");
  if (!cover || !screen || cover.dataset.opening) return;
  cover.dataset.opening = "true";
  // The app's first frames are the heavy ones; let them pass.
  await nextFrame();
  await nextFrame();

  const moving = [...screen.querySelectorAll<HTMLElement>(".spin, .bao path")].map((el) => [el, getComputedStyle(el).transform] as const);
  screen.classList.replace("wait", "still");
  for (const [el, transform] of moving) el.animate([{ transform }, { transform: "none" }], { duration: 150, easing: "ease-out" });

  await (screen.querySelector(".bao") ? explode(screen) : slice(screen));
  cover.remove();
}

function uncoverApp() {
  document.documentElement.style.backgroundColor = "";
  document.getElementById("splash")!.style.pointerEvents = "none";
}

// BØTKJÆR: the slash cuts across the whole screen and the halves slide away.
async function slice(screen: HTMLElement) {
  const hub = screen.querySelector(".hub")!.getBoundingClientRect();
  const x = hub.left + hub.width / 2;
  const y = hub.top + hub.height / 2;
  const line = document.createElement("div");
  line.className = "slice";
  line.style.left = `${x}px`;
  line.style.top = `${y}px`;
  screen.appendChild(line);
  await line.animate(
    [{ transform: "rotate(-43deg) scaleX(0)" }, { transform: "rotate(-43deg) scaleX(1)" }],
    { duration: 260, easing: "cubic-bezier(.6,0,.4,1)" }
  ).finished;

  // Two copies of the screen, each clipped to its side of the cut.
  const angle = (-43 * Math.PI) / 180;
  const [dx, dy] = [Math.cos(angle) * 4000, Math.sin(angle) * 4000];
  const halves = [1, -1].map((side) => {
    const half = document.createElement("div");
    half.style.cssText = "position:absolute;inset:0;will-change:transform";
    const copy = screen.cloneNode(true) as HTMLElement;
    const points = [[-dx, -dy], [dx, dy], [dx + side * dy, dy - side * dx], [-dx + side * dy, -dy - side * dx]];
    copy.style.clipPath = `polygon(${points.map(([px, py]) => `${x + px}px ${y + py}px`).join()})`;
    half.appendChild(copy);
    return half;
  });
  screen.before(...halves);
  await nextFrame();
  screen.remove();
  uncoverApp();
  await Promise.all(halves.map((half, i) => half.animate(
    [{ transform: "none" }, { transform: `translateY(${i ? 100 : -100}%)` }],
    { duration: 750, easing: "cubic-bezier(.7,0,.3,1)", fill: "forwards" }
  ).finished));
}

// 暴 (violent, explosive): it squeezes together, then blows up. The strokes fly
// off the screen and a jagged hole tears open behind them.
async function explode(screen: HTMLElement) {
  const logo = screen.querySelector<SVGElement>(".bao")!;
  const box = logo.getBoundingClientRect();
  const x = box.left + box.width / 2;
  const y = box.top + box.height / 2;
  await logo.animate(
    [
      { transform: "none" },
      { transform: "scale(.8)", offset: 0.55 },
      { transform: "scale(.76) rotate(-2.5deg)", offset: 0.7 },
      { transform: "scale(.74) rotate(2.5deg)", offset: 0.85 },
      { transform: "scale(.7)" },
    ],
    { duration: 380, easing: "ease-out", fill: "forwards" }
  ).finished;

  // The black moves to its own layer, which gets the hole.
  const black = document.createElement("div");
  black.style.cssText = "position:absolute;inset:0;background:#0a0a0a";
  screen.before(black);
  screen.style.background = "none";
  uncoverApp();

  const reach = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
  const spikes = 26;
  const hole = (radius: number) => {
    const points = Array.from({ length: spikes + 1 }, (_, i) => {
      const angle = ((i % spikes) / spikes) * 2 * Math.PI;
      // Long and short spikes, uneven so it looks torn. The short ones reach
      // the corners too once the hole is fully open.
      const r = radius * (i % 2 ? 1 : 1.45 + 0.3 * Math.sin((i % spikes) * 2.4));
      return `${x + Math.cos(angle) * r}px ${y + Math.sin(angle) * r}px`;
    });
    return `polygon(evenodd, 0px 0px, ${innerWidth}px 0px, ${innerWidth}px ${innerHeight}px, 0px ${innerHeight}px, 0px 0px, ${points.join()}, 0px 0px)`;
  };
  const tear = black.animate(
    [{ clipPath: hole(0) }, { clipPath: hole(reach * 1.1) }],
    { duration: 620, delay: 50, easing: "cubic-bezier(.3,.1,.5,1)", fill: "both" }
  );

  const unit = 411 / box.width; // the drawing's own units per pixel
  screen.querySelectorAll<SVGElement>(".bao path").forEach((stroke, i) => {
    const angle = Math.atan2(parseFloat(stroke.style.getPropertyValue("--by")), parseFloat(stroke.style.getPropertyValue("--bx")));
    const far = reach * 1.9 * unit;
    stroke.animate(
      [{ transform: "none" }, { transform: `translate(${Math.cos(angle) * far}px, ${Math.sin(angle) * far}px) rotate(${i % 2 ? 200 : -200}deg) scale(2.2)` }],
      { duration: 560 + (i % 4) * 50, easing: "cubic-bezier(.2,.5,.6,1)", fill: "forwards" }
    );
  });
  screen.querySelectorAll<HTMLElement>(".lab-zh b").forEach((letter, i) => {
    letter.animate(
      [{ transform: "none" }, { transform: `translate(${(i - 1) * reach * 0.6}px, ${reach * 1.3}px) rotate(${(i - 1) * 160}deg)` }],
      { duration: 480, easing: "cubic-bezier(.3,.3,.7,1)", fill: "forwards" }
    );
  });
  await tear.finished;
}
