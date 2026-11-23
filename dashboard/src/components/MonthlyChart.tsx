import type { MonthSummary } from "../../types";
import { formatUsd, shortMonth } from "../lib/format";

const CHART_HEIGHT = 220;
const BAR_AREA = 170;
const SLOT_WIDTH = 80;

/**
 * Bar chart of collected (solid) vs expected (faded) dollars per month, drawn as plain SVG
 * so there's no charting dependency. Hover a bar for exact numbers.
 */
export function MonthlyChart({ history }: { history: MonthSummary[] }) {
    if (history.length === 0) return <p className="muted">No payment history yet.</p>;

    const maxValue = Math.max(...history.map((month) => month.expectedUsd), 1);
    const width = history.length * SLOT_WIDTH;

    return (
        <svg viewBox={`0 0 ${width} ${CHART_HEIGHT}`} width="100%" role="img" aria-label="Collected versus expected payments by month">
            {history.map((month, index) => {
                const x = index * SLOT_WIDTH + 14;
                const expectedHeight = (month.expectedUsd / maxValue) * BAR_AREA;
                const collectedHeight = (month.collectedUsd / maxValue) * BAR_AREA;
                return (
                    <g key={month.month}>
                        <title>{`${month.month}: ${formatUsd(month.collectedUsd)} of ${formatUsd(month.expectedUsd)} (${month.paidCount}/${month.totalCount} paid)`}</title>
                        <rect className="chart-bar-bg" x={x} y={BAR_AREA - expectedHeight + 10} width={SLOT_WIDTH - 28} height={expectedHeight} rx={4} />
                        <rect className="chart-bar" x={x} y={BAR_AREA - collectedHeight + 10} width={SLOT_WIDTH - 28} height={collectedHeight} rx={4} />
                        <text className="chart-label" x={x + (SLOT_WIDTH - 28) / 2} y={BAR_AREA + 32} textAnchor="middle">{shortMonth(month.month)}</text>
                        <text className="chart-label" x={x + (SLOT_WIDTH - 28) / 2} y={BAR_AREA + 48} textAnchor="middle">{month.paidCount}/{month.totalCount}</text>
                    </g>
                );
            })}
        </svg>
    );
}
