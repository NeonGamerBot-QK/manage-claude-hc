import { ArrowRight } from "lucide-react";
import "./HcbConnectButton.css";

/** HCB's bank mark (roof, three columns, base), drawn to match the icon on hcb.hackclub.com. */
function HcbMark() {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
      <path
        d="M4 9.5 12 4l8 5.5M7.5 11v6M12 11v6m4.5-6v6M5 20h14"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.25"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** The "sign in with HCB" button that starts the OAuth flow in a new tab. */
export function HcbConnectButton({ connected }: { connected: boolean }) {
  return (
    <a
      className="hcb-connect"
      href="/hcb/connect"
      target="_blank"
      rel="noreferrer"
    >
      <span className="hcb-connect-mark">
        <HcbMark />
      </span>
      {connected ? "Reconnect HCB" : "Connect with HCB"}
      <ArrowRight size={16} className="hcb-connect-arrow" />
    </a>
  );
}
