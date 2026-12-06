// src/pages/clinical/triage/TriageDashboard.tsx

import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { apiClient } from "../../../api/apiClient";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { RefreshCw } from "lucide-react";
import {
  ClockIcon,
  UserIcon,
  ExclamationTriangleIcon,
} from "@heroicons/react/24/outline";
import { STALE_TIME } from "../../../lib/queryClient";
import { queryKeys } from "../../../lib/queryKeys";

interface WaitingPatient {
  id: number;
  triageLevel?: string | null;
  patient: {
    fullName: string;
    mrn: string;
    dateOfBirth: string;
    gender: string;
  };
  createdAt: string; // وقت الوصول
  _count: {
    triageAssessments: number;
  };
}

const ESI_META: Record<string, { rank: number; label: string; badgeClass: string; borderClass: string }> = {
  RESUSCITATION: {
    rank: 1,
    label: "ESI 1 - إنعاش",
    badgeClass: "bg-red-500/20 text-red-300 border border-red-500/40",
    borderClass: "border-l-red-500",
  },
  EMERGENT: {
    rank: 2,
    label: "ESI 2 - طارئ جداً",
    badgeClass: "bg-orange-500/20 text-orange-300 border border-orange-500/40",
    borderClass: "border-l-orange-500",
  },
  URGENT: {
    rank: 3,
    label: "ESI 3 - عاجل",
    badgeClass: "bg-yellow-500/20 text-yellow-300 border border-yellow-500/40",
    borderClass: "border-l-yellow-500",
  },
  LESS_URGENT: {
    rank: 4,
    label: "ESI 4 - أقل استعجالاً",
    badgeClass: "bg-emerald-500/20 text-emerald-300 border border-emerald-500/40",
    borderClass: "border-l-emerald-500",
  },
  NON_URGENT: {
    rank: 5,
    label: "ESI 5 - غير عاجل",
    badgeClass: "bg-sky-500/20 text-sky-300 border border-sky-500/40",
    borderClass: "border-l-sky-500",
  },
};

export function TriageDashboard() {
  const { t, i18n } = useTranslation();
  const isRtl = i18n.language === "ar";
  const navigate = useNavigate();
  const [nowMs, setNowMs] = useState(() => Date.now());

  const waitingQuery = useQuery({
    queryKey: queryKeys.triage.waiting,
    staleTime: STALE_TIME.CLINICAL_LIVE_MS,
    refetchInterval: 30_000,
    queryFn: async () => {
      const res = await apiClient.get<WaitingPatient[]>("/triage/waiting");
      return Array.isArray(res.data) ? res.data : [];
    },
  });

  useEffect(() => {
    const interval = setInterval(() => setNowMs(Date.now()), 30_000);
    return () => clearInterval(interval);
  }, []);

  const waitingList = waitingQuery.data ?? [];

  const getWaitTime = (arrivedAt: string) => {
    const diff = Math.max(0, nowMs - new Date(arrivedAt).getTime());
    return Math.floor(diff / 60000);
  };

  return (
    <div dir={isRtl ? "rtl" : "ltr"} className="p-6 space-y-6">
      <header className="flex justify-between items-center gap-3 flex-wrap">
        <div>
          <h1 className="text-2xl font-bold text-white">
            {t("triage.liveBoardTitle", "شاشة فرز الطوارئ (Live Triage Board)")}
          </h1>
          <p className="text-slate-400">
            {t("triage.liveBoardSubtitle", "قائمة المرضى بانتظار الفرز أو الطبيب")}
          </p>
        </div>
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => void waitingQuery.refetch()}
            data-testid="triage-refresh-btn"
            className="inline-flex items-center gap-1.5 bg-slate-800 hover:bg-slate-700 border border-slate-700 px-3 py-2 rounded-lg text-xs font-semibold text-slate-200 transition-colors cursor-pointer"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${waitingQuery.isFetching ? "animate-spin" : ""}`}
            />
            <span>{t("common.refresh", "تحديث")}</span>
          </button>
          <div className="bg-slate-800 px-4 py-2 rounded-lg text-slate-300">
            {t("triage.waitingCount", "العدد في الانتظار: ")} <span className="font-bold text-white">{waitingList.length}</span>
          </div>
        </div>
      </header>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {[...waitingList]
          .sort((a, b) => {
            const rankA = a.triageLevel ? (ESI_META[a.triageLevel]?.rank ?? 6) : 6;
            const rankB = b.triageLevel ? (ESI_META[b.triageLevel]?.rank ?? 6) : 6;
            if (rankA !== rankB) return rankA - rankB;
            return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
          })
          .map((encounter) => {
            const waitMinutes = getWaitTime(encounter.createdAt);
            const needsTriage = encounter._count.triageAssessments === 0;
            const esi = encounter.triageLevel ? ESI_META[encounter.triageLevel] : undefined;

            return (
              <div
                key={encounter.id}
                onClick={() => navigate(`/clinical/triage/assess/${encounter.id}`)}
                className={`
                  relative p-5 rounded-xl border cursor-pointer transition-all hover:scale-[1.01]
                  ${
                    esi
                      ? `bg-slate-900 border-l-4 ${esi.borderClass} border-slate-700`
                      : needsTriage
                        ? "bg-slate-900 border-l-4 border-l-amber-500 border-slate-700"
                        : "bg-slate-900 border-l-4 border-l-emerald-500 border-slate-700"
                  }
                `}
              >
                <div className="flex justify-between items-start mb-3">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-full bg-slate-800 flex items-center justify-center text-slate-400">
                      <UserIcon className="w-5 h-5" />
                    </div>
                    <div>
                      <h3 className="font-bold text-white">
                        {encounter.patient.fullName}
                      </h3>
                      <div className="text-xs text-slate-500 font-mono">
                        MRN: {encounter.patient.mrn}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    {esi && (
                      <span className={`px-2 py-0.5 rounded text-[11px] font-bold ${esi.badgeClass}`}>
                        {esi.label}
                      </span>
                    )}
                    {waitMinutes > 30 && (
                      <ExclamationTriangleIcon className="w-5 h-5 text-red-500 animate-pulse" />
                    )}
                  </div>
                </div>

                <div className="flex items-center justify-between text-sm mt-4 gap-2">
                  <div className="flex items-center gap-2 text-slate-400">
                    <ClockIcon className="w-4 h-4" />
                    <span>{t("triage.waitTime", "انتظار: ")} {waitMinutes} {t("triage.waitUnit.minute", "دقيقة")}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        navigate(`/encounters/${encounter.id}`);
                      }}
                      className="bg-sky-600/20 hover:bg-sky-600/35 text-sky-300 border border-sky-500/30 px-2.5 py-1 rounded text-xs font-semibold transition"
                    >
                      {t("triage.openEncounter", "فتح ملف الزيارة")}
                    </button>
                    {needsTriage ? (
                      <span className="bg-amber-500/10 text-amber-500 px-2 py-1 rounded text-xs font-bold">
                        {t("triage.waitingForTriage", "بانتظار الفرز")}
                      </span>
                    ) : (
                      <span className="bg-emerald-500/10 text-emerald-500 px-2 py-1 rounded text-xs">
                        {t("triage.triaged", "تم الفرز")}
                      </span>
                    )}
                  </div>
                </div>
              </div>
            );
          })}

        {waitingList.length === 0 && (
          <div className="col-span-full py-20 text-center text-slate-500 border border-dashed border-slate-800 rounded-xl">
            {t("triage.emptyQueue", "لا يوجد مرضى في الانتظار حالياً")}
          </div>
        )}
      </div>
    </div>
  );
}
