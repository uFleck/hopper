import { useTheme } from "../components/useTheme";
import { useStore } from "../store";
import AgentSheet from "./AgentSheet";
import EnvironmentsSheet from "./EnvironmentsSheet";
import SettingsSheet from "./SettingsSheet";
import "../styles/sheets.css";

/** The environments, agent and settings sheets, by `store.sheet`. The collections sheet is rendered elsewhere. */
export default function Sheets() {
  const sheet = useStore((s) => s.sheet);
  useTheme(useStore((s) => s.settings?.theme));
  return (
    <>
      {sheet === "environments" && <EnvironmentsSheet />}
      {sheet === "agent" && <AgentSheet />}
      {sheet === "settings" && <SettingsSheet />}
    </>
  );
}
