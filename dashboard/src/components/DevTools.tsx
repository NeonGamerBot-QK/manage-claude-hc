import { useState } from "react";
import type { DevPreview } from "../../types";
import { api } from "../lib/api";
import { formatUsd } from "../lib/format";
import { useResource } from "../lib/hooks";
import { Card } from "./ui/Card";
import "./DevTools.css";

/** Green-bordered test buttons, rendered only when the server runs in dev mode. */
export function DevTools() {
  const mode = useResource(api.devMode);
  const [shown, setShown] = useState<keyof DevPreview>();
  const [preview, setPreview] = useState<DevPreview>();
  const [error, setError] = useState<string>();
  const [result, setResult] = useState<string>();
  const [pulling, setPulling] = useState(false);

  if (!mode.data?.enabled) return null;

  const show = async (kind: keyof DevPreview) => {
    setShown(kind);
    setError(undefined);
    try {
      setPreview(await api.devPreview());
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    }
  };

  const forcePull = async () => {
    setPulling(true);
    setError(undefined);
    setResult(undefined);
    try {
      const { pull } = await api.devPreview();
      const confirmed = confirm(
        `This sends REAL money, even though DRY_RUN may be on.\n\n${formatUsd(pull.amountUsd)} from ${pull.from} to ${pull.to}\n"${pull.nameAndMemo}"`,
      );
      if (!confirmed) return;
      const transfer = await api.devPull();
      setResult(`Sent: transfer ${transfer.transferId} (${transfer.status})`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setPulling(false);
    }
  };

  const rows =
    preview && shown === "pull"
      ? [
          ["Amount", formatUsd(preview.pull.amountUsd)],
          ["From", preview.pull.from],
          ["To", preview.pull.to],
          ["Title", preview.pull.nameAndMemo],
          [
            "Right now",
            preview.pull.skippedBecause
              ? `Nothing pulled: ${preview.pull.skippedBecause}`
              : "Would be pulled",
          ],
        ]
      : preview && shown === "donation"
        ? [
            ["Amount", `${formatUsd(preview.donation.amountUsd)} every month`],
            ["Donor name", preview.donation.donorName],
            ["Memo", preview.donation.memo],
            ["Link", preview.donation.url],
          ]
        : [];

  return (
    <Card
      title="Dev tools"
      description="The two tests only preview. Force real pull moves money."
    >
      <div className="row" style={{ flexWrap: "wrap" }}>
        <button
          type="button"
          className="btn btn-outline dev-button"
          onClick={() => void show("pull")}
        >
          Test auto-pay pull
        </button>
        <button
          type="button"
          className="btn btn-outline dev-button"
          onClick={() => void show("donation")}
        >
          Test monthly donation
        </button>
        <button
          type="button"
          className="btn btn-outline dev-button"
          disabled={pulling}
          onClick={() => void forcePull()}
        >
          {pulling ? "Sending…" : "Force real pull"}
        </button>
      </div>
      {error && <p className="stat-note">{error}</p>}
      {result && <p className="stat-note">{result}</p>}
      {!error && rows.length > 0 && (
        <dl className="dev-output">
          {rows.map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      )}
    </Card>
  );
}
