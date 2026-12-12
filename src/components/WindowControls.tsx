import { useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { inTauri } from "../ipc";
import { Icon } from "../ui";

/** Read once: `getCurrentWindow` returns a new handle per call, which would re-subscribe on every render. */
const win = inTauri() ? getCurrentWindow() : null;

/** The buttons the native caption used to draw. The header is the title bar, so the app draws them itself. */
export default function WindowControls() {
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    if (!win) return;
    let live = true;
    const read = () => void win.isMaximized().then((on) => live && setMaximized(on), () => {});
    read();
    // Dragging the window across monitors changes nothing here, but a snapped or restored window does.
    const off = win.onResized(read);
    return () => {
      live = false;
      void off.then((stop) => stop());
    };
  }, []);

  if (!win) return null;
  const toggle = maximized ? "Restore" : "Maximize";

  return (
    <div className="hdr-win" role="group" aria-label="Window">
      <button type="button" className="win-btn" aria-label="Minimize" data-tip="Minimize" onClick={() => void win.minimize()}>
        <Icon name="minus" />
      </button>
      <button type="button" className="win-btn" aria-label={toggle} data-tip={toggle} onClick={() => void win.toggleMaximize()}>
        <Icon name={maximized ? "copy" : "square"} />
      </button>
      <button type="button" className="win-btn win-close" aria-label="Close" data-tip="Close" onClick={() => void win.close()}>
        <Icon name="x" />
      </button>
    </div>
  );
}
