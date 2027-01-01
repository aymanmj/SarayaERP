interface GrowthVisit {
  id: number;
  gestationalWeek?: number;
  efwGrams?: number | null;
  fundalHeight?: number | string | null;
}

interface Props {
  visits: GrowthVisit[];
}

// Hadlock reference percentiles (grams) at gestational weeks 20..40
const REF_WEEKS = [20, 24, 28, 32, 36, 40];
const REF_P10 = [280, 560, 1000, 1600, 2350, 3000];
const REF_P50 = [330, 670, 1200, 1950, 2800, 3500];
const REF_P90 = [390, 810, 1450, 2350, 3300, 4100];

export function FetalGrowthChart({ visits }: Props) {
  const efwPoints = visits
    .filter((v) => v.gestationalWeek != null && v.efwGrams != null && v.efwGrams > 0)
    .sort((a, b) => (a.gestationalWeek ?? 0) - (b.gestationalWeek ?? 0));

  if (efwPoints.length === 0) {
    return null;
  }

  const W = 560;
  const H = 190;
  const padL = 42;
  const padR = 16;
  const padT = 14;
  const padB = 26;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const xOf = (w: number) => padL + ((Math.min(42, Math.max(18, w)) - 18) / 24) * plotW;
  const yOf = (g: number) => padT + ((4500 - Math.min(4500, Math.max(0, g))) / 4500) * plotH;

  const refPoly = (arr: number[]) =>
    REF_WEEKS.map((w, i) => `${xOf(w)},${yOf(arr[i])}`).join(" ");

  const actualPoly = efwPoints
    .map((p) => `${xOf(p.gestationalWeek ?? 20)},${yOf(p.efwGrams ?? 0)}`)
    .join(" ");

  return (
    <div className="bg-slate-950/70 border border-slate-800 rounded-xl p-3 space-y-2">
      <div className="text-xs font-bold text-sky-400">
        منحنى نمو الجنين (Fetal Growth Curve — Hadlock EFW g)
      </div>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="w-full max-w-[640px] h-auto mx-auto"
        role="img"
        aria-label="منحنى نمو الجنين مقارنة بالمئوي العاشر والخمسين والتسعين"
      >
        {[0, 1000, 2000, 3000, 4000].map((g) => (
          <g key={g}>
            <line
              x1={padL}
              y1={yOf(g)}
              x2={W - padR}
              y2={yOf(g)}
              stroke="#1e293b"
              strokeWidth="1"
            />
            <text
              x={padL - 6}
              y={yOf(g) + 3}
              textAnchor="end"
              fill="#94a3b8"
              fontSize="9"
            >
              {g}
            </text>
          </g>
        ))}
        {REF_WEEKS.map((w) => (
          <text
            key={w}
            x={xOf(w)}
            y={H - 8}
            textAnchor="middle"
            fill="#94a3b8"
            fontSize="9"
          >
            W{w}
          </text>
        ))}
        <polyline
          fill="none"
          stroke="#64748b"
          strokeWidth="1.5"
          strokeDasharray="4,3"
          points={refPoly(REF_P10)}
        />
        <polyline
          fill="none"
          stroke="#10b981"
          strokeWidth="1.5"
          strokeDasharray="4,3"
          points={refPoly(REF_P50)}
        />
        <polyline
          fill="none"
          stroke="#64748b"
          strokeWidth="1.5"
          strokeDasharray="4,3"
          points={refPoly(REF_P90)}
        />
        <polyline fill="none" stroke="#38bdf8" strokeWidth="2.5" points={actualPoly} />
        {efwPoints.map((p) => (
          <circle
            key={p.id}
            cx={xOf(p.gestationalWeek ?? 20)}
            cy={yOf(p.efwGrams ?? 0)}
            r="4"
            fill="#38bdf8"
            stroke="#0f172a"
            strokeWidth="1.5"
          />
        ))}
      </svg>
      <div className="flex flex-wrap justify-center gap-4 text-[10px] text-slate-400">
        <span>— الوزن التقديري المقاس (EFW)</span>
        <span className="text-emerald-400">--- المرجع المتوسط (P50)</span>
        <span>--- النطاق الطبيعي (P10 / P90)</span>
      </div>
    </div>
  );
}
