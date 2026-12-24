import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { boot, showFatal } from "./boot";
import { hasAccount, isLinked, loadLocal, phoneState, refresh } from "./core/backend.phone";
import { Pair } from "./phone/Pair";
import { PhoneApp } from "./phone/PhoneApp";
import "@fontsource/barlow-condensed/600.css";
import "@fontsource/barlow-condensed/700.css";
import "./styles/phone.css";
import "./styles/phone-app.css";
import "./styles/skin.css";
import { applyPhoneLook } from "./core/appearance";

// An app, not a web page: no pinch-zoom (iOS ignores user-scalable=no, but not this).
for (const ev of ["gesturestart", "gesturechange"]) document.addEventListener(ev, (e) => e.preventDefault(), { passive: false });

// Your colours before anything draws, so nothing flashes.
applyPhoneLook();

if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});

const el = document.getElementById("root")!;
const root = createRoot(el);

function Message({ text, retry }: { text: string; retry?: () => void }) {
  return (
    <div className="pair">
      <img src="apple-touch-icon.png" alt="" className="pair-icon" />
      <p>{text}</p>
      {retry && (
        <button className="btn btn-primary" onClick={retry}>
          Try again
        </button>
      )}
    </div>
  );
}

async function start() {
  if (!(await isLinked())) {
    root.render(<Pair onDone={start} />);
    return;
  }
  if (!(await loadLocal().catch(() => false))) {
    // No copy on the phone yet: get the one in the cloud (or, for a new account, make it), showing each step.
    const t0 = Date.now();
    const show = () =>
      root.render(
        <Message
          text={`${phoneState.stage ?? "Getting your data from the cloud…"}${Date.now() - t0 > 15_000 ? ` (${Math.round((Date.now() - t0) / 1000)} s)` : ""}`}
          retry={Date.now() - t0 > 20_000 ? () => location.reload() : undefined}
        />,
      );
    show();
    const off = phoneState.onChange(show);
    const tick = window.setInterval(show, 1000);
    await refresh();
    off();
    window.clearInterval(tick);
    if (!phoneState.version) {
      root.render(
        <Message
          text={
            phoneState.error && (hasAccount() || !/Nothing has been sent/.test(phoneState.error))
              ? `Couldn't get your data from the cloud: ${phoneState.error}`
              : "The cloud has no copy from your PC yet. Open Pacelife on the PC (it sends a copy within a minute), then try again."
          }
          retry={start}
        />,
      );
      return;
    }
  }
  root.render(<Message text="Starting…" />);
  await boot({ withInit: false });
  root.render(
    <StrictMode>
      <PhoneApp />
    </StrictMode>,
  );
}

start().catch((e) => showFatal(el, e));

/*
 * Kept in the background, the app goes on running the version it was opened with. Back after five minutes or more,
 * it looks for a newer one and loads it, unless something's open that you could be in the middle of.
 */
let hiddenAt = 0;
document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    hiddenAt = Date.now();
    return;
  }
  if (!import.meta.env.PROD || !hiddenAt || Date.now() - hiddenAt < 5 * 60_000) return;
  void (async () => {
    const mine = document.querySelector<HTMLScriptElement>('script[type="module"][src]')?.src;
    const r = await fetch(location.pathname, { cache: "no-store" });
    if (!mine || !r.ok) return;
    const found = new DOMParser().parseFromString(await r.text(), "text/html").querySelector('script[type="module"][src]')?.getAttribute("src");
    if (!found) return;
    const next = new URL(found, location.href).href;
    const busy = document.querySelector(".ds-back, .run-modal, .modal, .p-sheet, input:focus, textarea:focus");
    // Once per version, so a page that can't move on doesn't reload for ever.
    if (next === mine || busy || sessionStorage.getItem("cc-updated-to") === next) return;
    sessionStorage.setItem("cc-updated-to", next);
    location.reload();
  })().catch(() => {});
});
