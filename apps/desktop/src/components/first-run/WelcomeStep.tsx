import HotkeyDemo from "./HotkeyDemo";
import { KeyCombo, StepHeader } from "./setupParts";

/**
 * Step 1: what PoPo does, in one line and one picture. The headline is
 * the product's own line from the v2 marketing images.
 */
export default function WelcomeStep({
  keys,
  modeName,
}: {
  keys: string[];
  modeName: string;
}) {
  return (
    <>
      <StepHeader title="Hold. Talk. Let go.">
        Hold <KeyCombo keys={keys} /> in any app and talk. When you let go,
        PoPo types what you said.
      </StepHeader>

      <HotkeyDemo keys={keys} modeName={modeName} />
    </>
  );
}
