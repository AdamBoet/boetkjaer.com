// Launch splash. Opening the home-screen app used to show a black screen until
// the server had answered. On a phone, a page load under /lab is now answered
// at once with splash() below, while the real page is already being fetched. When
// the server has answered, the splash navigates to the same URL, which gets that
// fetched response. On the way out it is sliced in two and the halves slide apart
// over the app (a view transition; that half of it is in app/globals.css).
const SPLASH_WINDOW_MS = 10_000;
const isPhone = /iPhone|iPad|iPod|Android/.test(self.navigator.userAgent);
let lastSplash = 0;
let pending = null; // { url, response }

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (!isPhone || request.mode !== "navigate" || request.method !== "GET") return;
  const url = new URL(request.url);
  // The two home-screen apps each have their own logo; 暴实验室 opens here.
  const mark = url.pathname.startsWith("/lab/hanzi") ? HANZI_MARK : MARK;
  // Query strings can carry one-time codes, which must not be fetched twice.
  if (url.origin !== self.location.origin || !/^\/lab(\/|$)/.test(url.pathname) || url.search) return;

  if (Date.now() - lastSplash < SPLASH_WINDOW_MS) {
    const early = pending?.url === url.href ? pending.response : null;
    pending = null;
    event.respondWith((early ?? fetch(request)).catch(() => html(offline(mark), 503)));
    return;
  }

  lastSplash = Date.now();
  // redirect: manual, so a redirect (e.g. to /login) is followed by the
  // browser and the address stays right.
  const response = fetch(url.href, { credentials: "same-origin", redirect: "manual", headers: { Accept: "text/html" } });
  response.catch(() => {}); // reported by the second navigation
  pending = { url: url.href, response };
  event.waitUntil(response.catch(() => {}));
  event.respondWith(html(splash(mark)));
});

// The splash asks when the real page has arrived.
self.addEventListener("message", (event) => {
  if (event.data !== "splash-ready?") return;
  event.waitUntil(
    Promise.resolve(pending?.response).catch(() => {}).then(() => {
      lastSplash = Date.now(); // a slow server must not lead to a second splash
      event.ports[0].postMessage("ready");
    })
  );
});

function html(body, status = 200) {
  return new Response(body, { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
}

const HEAD = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<meta name="theme-color" content="#0a0a0a"><title>Bøtkjær Labs</title>
<style>
@media (prefers-reduced-motion: no-preference) { @view-transition { navigation: auto } }
:root { --ink: #f5f5ef; --bg: #0a0a0a; --out: cubic-bezier(.16,1,.3,1) }
* { margin: 0; box-sizing: border-box }
html, body { height: 100%; background: var(--bg); color: var(--ink); overflow: hidden }
body { display: grid; place-items: center; font: italic 700 min(14.5vw, 92px)/1 "Helvetica Neue", Helvetica, Arial, sans-serif; -webkit-user-select: none; user-select: none }
.mark { position: relative }
/* It opens on a big O alone in the centre, which shrinks as the word opens. */
.word { display: flex; letter-spacing: -.02em; animation: shrink .7s .68s var(--out) both }
@keyframes shrink { from { transform: scale(1.8) } }
/* The letters are pushed out from behind the O. */
.side { display: flex; overflow: hidden; padding-block: .1em; margin-block: -.1em }
.side span { padding-inline: .05em; margin-inline: -.02em }
.l { justify-content: flex-end; animation: open-l .7s .72s var(--out) both }
.r { animation: open-r .8s .72s var(--out) both }
@keyframes open-l { from { max-width: 0 } to { max-width: .8em } }
@keyframes open-r { from { max-width: 0 } to { max-width: 3.6em } }
.o { position: relative }
/* The O is two halves, split along the slash, that jolt apart when it is cut. */
.o b { display: block; --x: 1.46em; --y: 1.364em; clip-path: polygon(calc(50% - var(--x)) calc(50% + var(--y) + .01em), -2em -2em, calc(50% + var(--x)) calc(50% - var(--y) + .01em)); animation: jolt .5s .44s both; --d: -1 }
.o b + b { position: absolute; inset: 0; clip-path: polygon(calc(50% - var(--x)) calc(50% + var(--y)), 3em 3em, calc(50% + var(--x)) calc(50% - var(--y))); --d: 1 }
@keyframes jolt { 30% { transform: translate(calc(var(--d) * .1em), calc(var(--d) * .06em)); animation-timing-function: cubic-bezier(.6,0,.2,1) } }
/* Slash: outer = the cut across the screen, inner = the spin while waiting. */
.cut, .spin { position: absolute; left: 50%; top: 50%; width: 0; height: 0 }
.cut i { position: absolute; height: .092em; width: 1.36em; left: -.68em; top: -.046em; background: var(--ink); transform: rotate(-43deg); will-change: transform; animation: cut .55s .3s both }
@keyframes cut {
  from { transform: rotate(-43deg) translateX(-130vmax) scale(18, 1.5); animation-timing-function: cubic-bezier(.3,.2,.2,1) }
  48% { transform: rotate(-43deg) translateX(0) scale(18, 1.5); animation-timing-function: cubic-bezier(.7,0,.2,1) }
  to { transform: rotate(-43deg) translateX(0) scale(1) }
}
.spin { animation: spin 1.7s 1.6s cubic-bezier(.75,0,.2,1) infinite }
@keyframes spin { 0% { transform: rotate(0) } 72%, 100% { transform: rotate(180deg) } }
.labs { position: absolute; right: .1em; top: 1.28em; display: flex; gap: .62em; font-size: .23em; top: 5.1em; letter-spacing: 0 }
.labs b { animation: rise .55s var(--out) both }
.labs b:nth-child(1) { animation-delay: 1.02s } .labs b:nth-child(2) { animation-delay: 1.08s }
.labs b:nth-child(3) { animation-delay: 1.14s } .labs b:nth-child(4) { animation-delay: 1.2s }
@keyframes rise { from { opacity: 0; transform: translateY(1em) } }
/* 暴: the strokes slam in one by one in writing order (g), the last one lands
   with a hit (svg), and while waiting they burst apart and snap back (path). */
.bao { display: block; width: min(50vw, 250px); overflow: visible; fill: var(--ink); animation: land .45s .8s var(--out) both }
.bao g { animation: slam .32s calc(var(--i) * 38ms) cubic-bezier(.5,0,.1,1) both }
@keyframes slam { from { transform: translate(var(--fx), var(--fy)) } }
.bao path { animation: burst 1.9s 1.7s infinite }
@keyframes burst {
  0% { transform: none; animation-timing-function: cubic-bezier(.1,.9,.2,1) }
  38% { transform: translate(var(--bx), var(--by)) rotate(var(--br)); animation-timing-function: cubic-bezier(.8,0,.9,.4) }
  58%, 100% { transform: none }
}
.bao path { transform-box: fill-box; transform-origin: center }
@keyframes land { from { transform: scale(1) } 25% { transform: scale(1.16) } to { transform: scale(1) } }
.lab-zh { display: flex; justify-content: center; gap: .18em; margin-top: 26px; font: italic 600 min(6.6vw, 32px)/1 "PingFang SC", "Noto Sans CJK SC", "Noto Sans SC", sans-serif }
.lab-zh b { font-weight: inherit; animation: rise .5s var(--out) both }
.lab-zh b:nth-child(1) { animation-delay: .92s } .lab-zh b:nth-child(2) { animation-delay: .99s } .lab-zh b:nth-child(3) { animation-delay: 1.06s }
/* The exit: a cut across the whole screen, then two halves (see the script). */
.slice { position: fixed; width: 300vmax; height: 7px; margin: -3.5px 0 0 -150vmax; background: var(--ink); transform: rotate(-43deg) }
.half { position: fixed; left: 0; top: 0; width: 100%; height: 100% }
.half > div { height: 100%; display: grid; place-items: center; background: var(--bg) }
/* Background-coloured text: browsers hold back the first frame until there is
   some text in it, and the animation itself opens on an empty screen. */
.first { position: fixed; z-index: -1; top: 50%; color: var(--bg); font-size: 16px }
.note { position: fixed; inset: auto 0 calc(env(safe-area-inset-bottom) + 48px); text-align: center; font: 400 14px/1.5 -apple-system, system-ui, sans-serif; color: #a1a1aa }
.slow { animation: rise .4s 8s both }
button { margin-top: 12px; padding: 10px 20px; border: 1px solid #3f3f46; border-radius: 10px; background: none; color: var(--ink); font: 500 14px -apple-system, system-ui, sans-serif }
button:focus-visible { outline: 2px solid var(--ink); outline-offset: 3px }
@media (prefers-reduced-motion: reduce) { .word, .side, .o b, .cut i, .labs b, .spin, .bao, .bao g, .bao path, .lab-zh b { animation: none } }
.still .word, .still .side, .still .o b, .still .cut i, .still .labs b, .still .spin, .still .bao, .still .bao g, .still .bao path, .still .lab-zh b { animation: none }
</style></head>`;

const MARK = `<div class="mark" role="img" aria-label="Bøtkjær Labs"><div class="word" aria-hidden="true">
<div class="side l"><span>B</span></div><div class="o hub"><b>O</b><b>O</b><div class="spin"><div class="cut"><i></i></div></div></div><div class="side r"><span>TKJÆR</span></div>
</div><div class="labs" aria-hidden="true"><b>L</b><b>A</b><b>B</b><b>S</b></div></div>`;

// The 15 strokes of 暴 as drawn in app/lab/hanzi/apple-icon.png, in writing
// order: [path, where it flies in from (x, y), centre (x, y)].
const BAO = [
  ["M413 335H456L425 459H382Z", 325, -1300, 419, 397],
  ["M413 335H707L677 459H634L657 367H405Z", 1100, 0, 600, 380],
  ["M420 382H672L665 411H413Z", -1100, 0, 542, 397],
  ["M390 428H684L677 459H382Z", 1100, 0, 533, 444],
  ["M357 475H693L685 508H348Z", -1100, 0, 521, 492],
  ["M449 459H491L466 561H423Z", 325, -1300, 457, 510],
  ["M567 459H610L584 561H542Z", 325, -1300, 576, 510],
  ["M323 525H701L692 561H314Z", 1100, 0, 508, 543],
  ["M407 561H458Q446 572 431 582L398 603Q356 626 310 641L297 604Q365 587 407 561Z", 1000, -500, 377, 601],
  ["M556 561H602C620 578 650 594 688 604L660 642C635 632 612 620 591 603C575 590 563 577 556 561Z", -1000, -600, 622, 601],
  ["M431 582L456 602L426 627L398 603Z", -900, -750, 427, 604],
  ["M568 579L526 601L540 629Q567 618 591 603Z", 1000, -500, 558, 604],
  ["M482 571H525L499 677C492 702 475 712 452 713H402L403 675Q425 678 446 677C454 677 458 672 460 665Z", 325, -1300, 470, 642],
  ["M304 671Q380 653 447 625L448 657Q380 691 311 708Z", -1000, 380, 377, 667],
  ["M535 632Q592 648 652 678L619 713Q564 677 509 661Z", 1000, 560, 580, 672],
];
const HANZI_MARK = `<div role="img" aria-label="暴实验室"><svg class="bao hub" viewBox="297 335 411 378" aria-hidden="true">${BAO.map(([d, fx, fy, cx, cy], i) => {
  const [x, y] = [cx - 502, (cy - 524) * (cy > 524 ? 0.35 : 1)]; // less room below: 实验室
  return `<g style="--i:${i};--fx:${fx}px;--fy:${fy}px"><path style="--bx:${Math.round(x * 0.75)}px;--by:${Math.round(y * 0.75)}px;--br:${(i % 2 ? 1 : -1) * (6 + (i % 4) * 4)}deg" d="${d}"/></g>`;
}).join("")}</svg><div class="lab-zh" aria-hidden="true"><b>实</b><b>验</b><b>室</b></div></div>`;

const splash = (mark) => `${HEAD}<body><p class="first" aria-hidden="true">Bøtkjær Labs</p>${mark}<p class="note slow">Slow connection, still loading…</p>
<script>
(function () {
  var CALM = matchMedia("(prefers-reduced-motion: reduce)").matches;
  // Long enough for the logo to finish. The real page is loading meanwhile.
  var MIN_MS = CALM ? 200 : 1350;
  var body = document.body, cut;

  function go(direct) {
    try { sessionStorage.setItem("splashAt", Date.now()); } catch (e) {}
    location.replace(location.pathname + (direct ? "?app" : "") + location.hash);
  }

  // Bring the waiting loop to rest and cut across the screen, through the logo.
  function slice() {
    var hub = document.querySelector(".hub").getBoundingClientRect();
    cut = { x: hub.left + hub.width / 2, y: hub.top + hub.height / 2 };
    var moving = [].map.call(document.querySelectorAll(".spin, .bao path"), function (el) {
      return [el, getComputedStyle(el).transform];
    });
    body.classList.add("still");
    moving.forEach(function (m) {
      m[0].animate([{ transform: m[1] }, { transform: "none" }], { duration: 150, easing: "ease-out" });
    });
    var line = document.createElement("div");
    line.className = "slice";
    line.style.left = cut.x + "px";
    line.style.top = cut.y + "px";
    body.appendChild(line);
    line.animate([{ transform: "rotate(-43deg) scaleX(0)" }, { transform: "rotate(-43deg) scaleX(1)" }], { duration: 240, easing: "cubic-bezier(.6,0,.4,1)" });
  }

  // Two copies of the screen, one on each side of the cut. The browser takes
  // pictures of them and globals.css slides those apart over the new page.
  function split() {
    var far = 4000, a = (-43 * Math.PI) / 180, dx = Math.cos(a) * far, dy = Math.sin(a) * far;
    var content = body.innerHTML;
    body.innerHTML = "";
    [1, -1].forEach(function (side, i) {
      var pts = [[-dx, -dy], [dx, dy], [dx + side * dy, dy - side * dx], [-dx + side * dy, -dy - side * dx]];
      var half = document.createElement("div"), inner = document.createElement("div");
      half.className = "half";
      half.style.viewTransitionName = i ? "splash-lower" : "splash-upper";
      inner.innerHTML = content;
      inner.style.clipPath = "polygon(" + pts.map(function (p) { return cut.x + p[0] + "px " + (cut.y + p[1]) + "px"; }).join() + ")";
      half.appendChild(inner);
      body.appendChild(half);
    });
  }
  addEventListener("pageswap", function (e) { if (e.viewTransition && cut) split(); });

  // Never loop: a second splash right after the first means the worker lost
  // track, and a query string always goes straight to the network.
  var last = 0;
  try { last = +sessionStorage.getItem("splashAt"); } catch (e) {}
  if (Date.now() - last < 8000) return void setTimeout(go, 200, true);

  var ready = new Promise(function (done) {
    var worker = navigator.serviceWorker && navigator.serviceWorker.controller;
    if (!worker) return done();
    var channel = new MessageChannel();
    channel.port1.onmessage = done;
    worker.postMessage("splash-ready?", [channel.port2]);
    setTimeout(done, 20000); // the worker was stopped: load the page the normal way
  });
  var shown = new Promise(function (done) { setTimeout(done, MIN_MS); });
  Promise.all([ready, shown]).then(function () {
    if (CALM) return go();
    slice();
    setTimeout(go, 200);
  });
})();
</script></body></html>`;

const offline = (mark) => `${HEAD}<body class="still">${mark}<div class="note"><p>Can't reach the server. Check your connection.</p>
<button onclick="location.reload()">Try again</button></div></body></html>`;

self.addEventListener("push", (event) => {
  const data = event.data ? event.data.json() : {};
  event.waitUntil(
    self.registration.showNotification(data.title || "Hanzi", {
      body: data.body || "",
      icon: "/icon.png",
      data: { url: data.url },
    })
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(clients.openWindow(event.notification.data?.url || "/lab/hanzi"));
});
