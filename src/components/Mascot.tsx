import type { MascotKind } from "../store";
import { HopperMark } from "./HopperMark";

export function Mascot({ state, size = 40, approvalMark = true }: { state: MascotKind; size?: number; approvalMark?: boolean }) {
  return (
    <span className={`mascot mascot--${state}`} style={{ width: size, height: size }} role="img" aria-label={`Hopper: ${state}`}>
      <HopperMark size={size} state={state} />
      {approvalMark && state === "approval" && <i className="mascot-bang" aria-hidden="true">!</i>}
    </span>
  );
}
