import { useState } from "react";
import { api } from "../lib/api";
import { useResource } from "../lib/hooks";
import { Button } from "./ui/Button";
import { Dialog } from "./ui/Dialog";

/** Popup shown on opening the site to flagged members who haven't set auto-pay up. */
export function AutopayPrompt({ route }: { route: string }) {
  const self = useResource(api.self);
  const [dismissed, setDismissed] = useState(false);

  if (!self.data?.needsAutopaySetup || dismissed || route === "autopay")
    return null;

  return (
    <Dialog
      title="Set up auto-pay"
      description="Your Claude seat is flagged for its payment history. Connect your HCB account so it gets paid automatically each month."
      onClose={() => setDismissed(true)}
      footer={
        <>
          <Button variant="outline" onClick={() => setDismissed(true)}>
            Not now
          </Button>
          <Button
            onClick={() => {
              setDismissed(true);
              window.location.hash = "#/autopay";
            }}
          >
            Set up auto-pay
          </Button>
        </>
      }
    />
  );
}
