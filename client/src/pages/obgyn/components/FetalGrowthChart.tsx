interface GrowthVisit {
  id: number;
  gestationalWeek?: number;
  efwGrams?: number | null;
  fundalHeight?: number | string | null;
}

interface Props {
  visits: GrowthVisit[];
}

// Kiserud et al. (2017), WHO Fetal Growth Charts, table 11, sex-independent.
// https://doi.org/10.1371/journal.pmed.1002220
const REF_WEEKS=Array.from({length:21},(_,i)=>20+i);
const REF_P10=[286,345,412,489,576,673,780,898,1026,1165,1313,1470,1635,1807,1985,2167,2352,2537,2723,2905,3084];
const REF_P50=[330,398,476,565,665,778,902,1039,1189,1350,1523,1707,1901,2103,2312,2527,2745,2966,3186,3403,3617];
const REF_P90=[380,458,548,650,765,894,1038,1196,1368,1554,1753,1964,2187,2419,2659,2904,3153,3403,3652,3897,4135];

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

  const top=Math.max(4500,...efwPoints.map(v=>v.efwGrams??0));
  const first=Math.min(18,...efwPoints.map(v=>v.gestationalWeek??18));
  const last=Math.max(42,...efwPoints.map(v=>v.gestationalWeek??42));
  const xOf = (w: number) => padL + ((w-first)/(last-first)) * plotW;
  const yOf = (g: number) => padT + ((top-g)/top) * plotH;

  const refPoly = (arr: number[]) =>
    REF_WEEKS.map((w, i) => `${xOf(w)},${yOf(arr[i])}`).join(" ");

  const actualPoly = efwPoints
    .map((p) => `${xOf(p.gestationalWeek ?? 20)},${yOf(p.efwGrams ?? 0)}`)
    .join(" ");

  return (
    <div className="bg-slate-950/70 border border-slate-800 rounded-xl p-3 space-y-2">
      <div className="text-xs font-bold text-sky-400">
        منحنى نمو الجنين • الوزن التقديري بالغرام ومئينات WHO للأسبوع 20–40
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
        {REF_WEEKS.filter(w=>w%4===0).map((w) => (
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
        <span className="text-emerald-400">--- الوسيط المرجعي (P50)</span>
        <span>--- مرجع WHO للمقارنة (P10 / P90)</span>
      </div>
    </div>
  );
}
