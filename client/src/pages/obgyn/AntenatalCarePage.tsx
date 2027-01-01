import { useState, useEffect } from 'react';
import { apiClient } from '../../api/apiClient';
import { toast } from 'sonner';
import { useSearchParams, useNavigate } from 'react-router-dom';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useTranslation } from 'react-i18next';
import { Printer, AlertTriangle } from 'lucide-react';
import { AntenatalCardPrintModal, type AncCardAlert, type AncCardData } from './components/AntenatalCardPrintModal';
import { FetalGrowthChart } from './components/FetalGrowthChart';

interface AntenatalCare {
  id: number;
  patientId: number;
  lmpDate: string;
  eddDate: string;
  gravida: number;
  para: number;
  bloodGroup?: string;
  rhFactor?: string;
  partnerRhFactor?: string;
  rhIncompatible?: boolean;
  antiDWeek28Given?: boolean;
  antiDPostpartumGiven?: boolean;
  riskLevel: string;
  riskFactors?: string;
  status: string;
  currentGestationalWeek?: number;
  daysToEDD?: number;
  hospital?: AncCardData['hospital'];
  patient?: { fullName: string; mrn: string; dateOfBirth?: string; nationalId?: string; phone?: string };
  doctor?: { fullName: string };
  visits: AntenatalVisit[];
  _count?: { visits: number };
}

interface AntenatalVisit {
  id: number;
  visitDate: string;
  gestationalWeek?: number;
  weight?: number;
  bloodPressureSys?: number;
  bloodPressureDia?: number;
  fundalHeight?: number;
  fetalHeartRate?: number;
  fetalMovement?: boolean;
  presentation?: string;
  edema: boolean;
  urineProtein?: string;
  urineGlucose?: string;
  hemoglobin?: number;
  bpdMm?: number;
  hcMm?: number;
  acMm?: number;
  flMm?: number;
  efwGrams?: number;
  afiCm?: number;
  placentaPosition?: string;
  fastingGlucoseMgDl?: number;
  ogtt2hMgDl?: number;
  cdssAlertsJson?: AncCardAlert[];
  complaints?: string;
  notes?: string;
  nextVisitDate?: string;
}

export default function AntenatalCarePage() {
  const { t, i18n } = useTranslation();
  const isRtl = i18n.language === 'ar';
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const patientId = searchParams.get('patientId');
  const careId = searchParams.get('careId');

  const [care, setCare] = useState<AntenatalCare | null>(null);
  const [cares, setCares] = useState<AntenatalCare[]>([]);
  const [loading, setLoading] = useState(true);
  const [showNewCareForm, setShowNewCareForm] = useState(false);
  const [showVisitForm, setShowVisitForm] = useState(false);
  const [showAncCardPrint, setShowAncCardPrint] = useState(false);

  // Patient selector when opened directly from sidebar (/obgyn/anc)
  const [selectedPatientId, setSelectedPatientId] = useState<number | ''>('');
  const [selectedPatientInfo, setSelectedPatientInfo] = useState<{ fullName: string; mrn: string } | null>(null);
  const [patientSearch, setPatientSearch] = useState('');
  const [patientSearchResults, setPatientSearchResults] = useState<Array<{ id: number; fullName: string; mrn: string; phone?: string }>>([]);
  const [showPatientResults, setShowPatientResults] = useState(false);

  // New Care Form
  const [lmpDate, setLmpDate] = useState('');
  const [gravida, setGravida] = useState(1);
  const [para, setPara] = useState(0);
  const [bloodGroup, setBloodGroup] = useState('');
  const [rhFactor, setRhFactor] = useState('');
  const [partnerRhFactor, setPartnerRhFactor] = useState('');
  const [riskLevel, setRiskLevel] = useState('LOW');
  const [riskFactors, setRiskFactors] = useState('');

  // Visit Form
  const [visitWeight, setVisitWeight] = useState<number | ''>('');
  const [bpSys, setBpSys] = useState<number | ''>('');
  const [bpDia, setBpDia] = useState<number | ''>('');
  const [fundalHeight, setFundalHeight] = useState<number | ''>('');
  const [fhr, setFhr] = useState<number | ''>('');
  const [fetalMovement, setFetalMovement] = useState(true);
  const [presentation, setPresentation] = useState('');
  const [edema, setEdema] = useState(false);
  const [urineProtein, setUrineProtein] = useState('Nil');
  const [urineGlucose, setUrineGlucose] = useState('Nil');
  const [hemoglobin, setHemoglobin] = useState<number | ''>('');
  const [complaints, setComplaints] = useState('');
  const [visitNotes, setVisitNotes] = useState('');
  const [nextVisitDate, setNextVisitDate] = useState('');
  // Ultrasound Biometry & GDM screening (OB-Wave 2)
  const [bpdMm, setBpdMm] = useState<number | ''>('');
  const [hcMm, setHcMm] = useState<number | ''>('');
  const [acMm, setAcMm] = useState<number | ''>('');
  const [flMm, setFlMm] = useState<number | ''>('');
  const [afiCm, setAfiCm] = useState<number | ''>('');
  const [placentaPosition, setPlacentaPosition] = useState('');
  const [fastingGlucoseMgDl, setFastingGlucoseMgDl] = useState<number | ''>('');
  const [ogtt2hMgDl, setOgtt2hMgDl] = useState<number | ''>('');

  const previewHadlockEfw = (() => {
    if (bpdMm === '' || hcMm === '' || acMm === '' || flMm === '') return null;
    if (bpdMm <= 0 || hcMm <= 0 || acMm <= 0 || flMm <= 0) return null;
    const bpd = bpdMm / 10;
    const hc = hcMm / 10;
    const ac = acMm / 10;
    const fl = flMm / 10;
    const efw = Math.pow(
      10,
      1.3596 - 0.00386 * ac * fl + 0.0064 * hc + 0.00061 * bpd * ac + 0.0424 * ac + 0.174 * fl,
    );
    return Number.isFinite(efw) && efw > 0 ? Math.round(efw) : null;
  })();

  useEffect(() => {
    if (careId) {
      loadCare(Number(careId));
    } else if (patientId) {
      setCare(null);
      loadPatientCares(Number(patientId));
    } else {
      setCare(null);
      loadActiveCares();
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [careId, patientId]);

  const loadCare = async (id: number) => {
    try {
      setLoading(true);
      const res = await apiClient.get(`/obgyn/anc/${id}`);
      setCare(res.data);
    } catch {
      toast.error(t('obgyn.anc.toast.loadCareError', 'فشل تحميل سجل الحمل'));
    } finally {
      setLoading(false);
    }
  };

  const loadPatientCares = async (pid: number) => {
    try {
      setLoading(true);
      const res = await apiClient.get(`/obgyn/anc/patient/${pid}`);
      setCares(Array.isArray(res.data) ? res.data : []);
    } catch {
      toast.error(t('obgyn.anc.toast.loadCaresError', 'فشل تحميل سجلات الحمل'));
    } finally {
      setLoading(false);
    }
  };

  const loadActiveCares = async () => {
    try {
      setLoading(true);
      const res = await apiClient.get('/obgyn/anc');
      setCares(Array.isArray(res.data) ? res.data : []);
    } catch {
      toast.error(t('obgyn.anc.toast.loadCaresError', 'فشل تحميل سجلات الحمل'));
    } finally {
      setLoading(false);
    }
  };

  const searchPatients = async (query: string) => {
    setPatientSearch(query);
    if (query.trim().length < 2) {
      setPatientSearchResults([]);
      setShowPatientResults(false);
      return;
    }
    try {
      const res = await apiClient.get('/patients', { params: { search: query.trim(), limit: 8, gender: 'FEMALE' } });
      const items = res.data?.items || res.data?.data || [];
      setPatientSearchResults(items);
      setShowPatientResults(items.length > 0);
    } catch {
      /* ignore search transient failure */
    }
  };

  const selectPatient = (p: { id: number; fullName: string; mrn: string }) => {
    setSelectedPatientId(p.id);
    setSelectedPatientInfo({ fullName: p.fullName, mrn: p.mrn });
    setPatientSearch('');
    setPatientSearchResults([]);
    setShowPatientResults(false);
  };

  const clearSelectedPatient = () => {
    setSelectedPatientId('');
    setSelectedPatientInfo(null);
    setPatientSearch('');
  };

  const handleCreateCare = async () => {
    const effectivePatientId = patientId ? Number(patientId) : selectedPatientId;
    if (!effectivePatientId) {
      return toast.error(t('obgyn.anc.toast.patientRequired', 'يرجى اختيار المريضة أولاً'));
    }
    if (!lmpDate) return toast.error(t('obgyn.anc.toast.lmpDateRequired', 'يرجى تحديد تاريخ آخر دورة'));
    try {
      const res = await apiClient.post('/obgyn/anc', {
        patientId: effectivePatientId,
        lmpDate: new Date(lmpDate).toISOString(),
        gravida, para, bloodGroup, rhFactor, partnerRhFactor: partnerRhFactor || undefined,
        riskLevel, riskFactors,
      });
      toast.success(t('obgyn.anc.toast.createCareSuccess', 'تم تسجيل الحمل بنجاح'));
      setShowNewCareForm(false);
      clearSelectedPatient();
      navigate(`/obgyn/anc?careId=${res.data.id}`, { replace: true });
     
    } catch (err: any) {
      toast.error(err.response?.data?.message || t('obgyn.anc.toast.createCareError', 'فشل تسجيل الحمل'));
    }
  };

  const handleAddVisit = async () => {
    if (!care) return;
    try {
      const visitRes = await apiClient.post('/obgyn/anc/visits', {
        antenatalCareId: care.id,
        weight: visitWeight || undefined,
        bloodPressureSys: bpSys || undefined,
        bloodPressureDia: bpDia || undefined,
        fundalHeight: fundalHeight || undefined,
        fetalHeartRate: fhr || undefined,
        fetalMovement,
        presentation: presentation || undefined,
        edema,
        urineProtein, urineGlucose,
        hemoglobin: hemoglobin || undefined,
        bpdMm: bpdMm !== '' ? bpdMm : undefined,
        hcMm: hcMm !== '' ? hcMm : undefined,
        acMm: acMm !== '' ? acMm : undefined,
        flMm: flMm !== '' ? flMm : undefined,
        afiCm: afiCm !== '' ? afiCm : undefined,
        placentaPosition: placentaPosition || undefined,
        fastingGlucoseMgDl: fastingGlucoseMgDl !== '' ? fastingGlucoseMgDl : undefined,
        ogtt2hMgDl: ogtt2hMgDl !== '' ? ogtt2hMgDl : undefined,
        complaints: complaints || undefined,
        notes: visitNotes || undefined,
        nextVisitDate: nextVisitDate ? new Date(nextVisitDate).toISOString() : undefined,
      });
      const alertCount = visitRes.data?.cdssEvaluation?.alerts?.length ?? 0;
      if (alertCount > 0) {
        toast.warning(`تم حفظ الزيارة مع رصد ${alertCount} إنذار سريري للأم/الجنين!`);
      } else {
        toast.success(t('obgyn.anc.toast.addVisitSuccess', 'تم إضافة زيارة المتابعة'));
      }
      setShowVisitForm(false);
      loadCare(care.id);
      setVisitWeight(''); setBpSys(''); setBpDia(''); setFundalHeight('');
      setFhr(''); setFetalMovement(true); setPresentation(''); setEdema(false);
      setUrineProtein('Nil'); setUrineGlucose('Nil'); setHemoglobin('');
      setBpdMm(''); setHcMm(''); setAcMm(''); setFlMm('');
      setAfiCm(''); setPlacentaPosition(''); setFastingGlucoseMgDl(''); setOgtt2hMgDl('');
      setComplaints(''); setVisitNotes(''); setNextVisitDate('');
     
    } catch (err: any) {
      toast.error(err.response?.data?.message || t('obgyn.anc.toast.addVisitError', 'فشل إضافة الزيارة'));
    }
  };

  const handleUpdatePartnerRh = async (value: string) => {
    if (!care) return;
    try {
      await apiClient.patch(`/obgyn/anc/${care.id}/partner-rh`, { partnerRhFactor: value });
      toast.success(t('obgyn.anc.toast.updatePartnerRhSuccess', 'تم تحديث Rh الزوج'));
      loadCare(care.id);
    } catch {
      toast.error(t('obgyn.anc.toast.updatePartnerRhError', 'فشل تحديث Rh الزوج'));
    }
  };

  const handleRecordAntiD = async (type: 'week28' | 'postpartum') => {
    if (!care) return;
    try {
      await apiClient.patch(`/obgyn/anc/${care.id}/anti-d`, { type });
      toast.success(t('obgyn.anc.toast.recordAntiDSuccess', 'تم تسجيل حقنة Anti-D'));
      loadCare(care.id);
    } catch {
      toast.error(t('obgyn.anc.toast.recordAntiDError', 'فشل تسجيل الحقنة'));
    }
  };

  const riskColors: Record<string, string> = {
    LOW: 'text-green-400 bg-green-500/10 border-green-500/30',
    MEDIUM: 'text-yellow-400 bg-yellow-500/10 border-yellow-500/30',
    HIGH: 'text-red-400 bg-red-500/10 border-red-500/30',
  };

  const statusLabels: Record<string, string> = {
    ACTIVE: t('obgyn.anc.status.active', 'حمل نشط'),
    DELIVERED: t('obgyn.anc.status.delivered', 'تمت الولادة'),
    MISCARRIAGE: t('obgyn.anc.status.miscarriage', 'إجهاض'),
    ECTOPIC: t('obgyn.anc.status.ectopic', 'حمل خارج الرحم'),
    CANCELLED: t('obgyn.anc.status.cancelled', 'ملغي'),
  };

  if (loading) return <div className="p-8 text-center text-slate-400">{t('obgyn.anc.loading', 'جاري التحميل...')}</div>;

  // === Single Care View ===
  if (care) {
    const isRhNegative = care.rhFactor === 'Negative';
    const showRhWarning = isRhNegative && care.status === 'ACTIVE';

    return (
      <div className="container mx-auto p-6 space-y-6" dir={isRtl ? "rtl" : "ltr"}>
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-2xl font-bold text-white">{t('obgyn.anc.title', 'متابعة الحمل')}</h1>
            <p className="text-slate-400">{care.patient?.fullName} — {t('obgyn.anc.mrn', ' — MRN: ')}{care.patient?.mrn}</p>
          </div>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              onClick={() => setShowAncCardPrint(true)}
              className="bg-sky-600 hover:bg-sky-500 text-white inline-flex items-center gap-1.5"
            >
              <Printer className="w-4 h-4" />
              طباعة بطاقة متابعة الحمل
            </Button>
            <Button variant="secondary" onClick={() => {
              if (patientId) {
                navigate(`/obgyn/anc?patientId=${patientId}`, { replace: true });
              } else {
                navigate('/obgyn/anc', { replace: true });
              }
            }} className="bg-slate-800 text-slate-200 hover:bg-slate-700">{t('obgyn.anc.btn.back', 'رجوع')}</Button>
          </div>
        </div>

        {/* === Maternal-Fetal CDSS Risk Alert Banner (OB-Wave 2) === */}
        {(() => {
          const allAlerts = care.visits.flatMap((v) =>
            Array.isArray(v.cdssAlertsJson) ? v.cdssAlertsJson : [],
          );
          if (allAlerts.length === 0) return null;
          const hasCritical = allAlerts.some((a) => a.severity === 'CRITICAL');
          return (
            <div className={`rounded-xl p-4 border-2 ${hasCritical ? 'bg-rose-950/40 border-rose-500/60' : 'bg-amber-950/30 border-amber-500/50'}`}>
              <div className="flex items-center gap-2 font-bold text-sm mb-2 text-rose-200">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                إنذارات السلامة السريرية للأم والجنين ({allAlerts.length})
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-xs">
                {allAlerts.slice(-6).map((a, idx) => (
                  <div
                    key={`${a.code}-${idx}`}
                    className={`rounded-lg px-3 py-2 border ${
                      a.severity === 'CRITICAL'
                        ? 'bg-rose-950/60 border-rose-500/40 text-rose-200'
                        : 'bg-amber-950/40 border-amber-500/40 text-amber-200'
                    }`}
                  >
                    <div className="font-bold">{a.titleAr}</div>
                    <div className="opacity-90 mt-0.5">{a.messageAr}</div>
                  </div>
                ))}
              </div>
            </div>
          );
        })()}

        {/* === Rh Warning Banner === */}
        {showRhWarning && (
          <div className={`rounded-xl p-4 border-2 ${care.rhIncompatible ? 'bg-red-950/40 border-red-500/60' : 'bg-amber-950/30 border-amber-500/40'}`}>
            <div className="flex items-start gap-3">
              <span className="text-3xl">{care.rhIncompatible ? '🔴' : '⚠️'}</span>
              <div className="flex-1">
                <h3 className={`font-bold text-lg ${care.rhIncompatible ? 'text-red-400' : 'text-amber-400'}`}>
                  {care.rhIncompatible ? t('obgyn.anc.rh.incompatibleTitle', 'عدم توافق Rh مؤكد — بروتوكول Anti-D مفعّل') : t('obgyn.anc.rh.negativeWarningTitle', 'تنبيه: الأم Rh سالب (-)')}
                </h3>
                <p className="text-slate-300 text-sm mt-1">
                  {care.rhIncompatible
                    ? t('obgyn.anc.rh.incompatibleText', 'الزوج Rh موجب أو غير معروف. يجب إعطاء حقنة Anti-D في الأسبوع 28 وبعد الولادة مباشرة.')
                    : t('obgyn.anc.rh.checkPartnerText', 'يرجى فحص فصيلة دم الزوج لتحديد ما إذا كان هناك خطر عدم توافق Rh.')}
                </p>

                {/* Partner Rh Update */}
                <div className="flex items-center gap-3 mt-3">
                  <Label className="text-slate-300 whitespace-nowrap">{t('obgyn.anc.rh.partnerRh', 'Rh الزوج:')}</Label>
                  <Select
                    value={care.partnerRhFactor || 'none'}
                    onValueChange={(v) => { if (v !== 'none') handleUpdatePartnerRh(v); }}
                  >
                    <SelectTrigger className="bg-slate-950 border-slate-600 text-white w-48"><SelectValue /></SelectTrigger>
                    <SelectContent className="bg-slate-900 border-slate-700 text-white">
                      <SelectItem value="none" className="focus:bg-slate-800 focus:text-white">{t('obgyn.anc.rh.notSpecified', 'غير محدد')}</SelectItem>
                      <SelectItem value="Positive" className="focus:bg-slate-800 focus:text-white">{t('obgyn.anc.rh.positive', 'موجب (+)')}</SelectItem>
                      <SelectItem value="Negative" className="focus:bg-slate-800 focus:text-white">{t('obgyn.anc.rh.negative', 'سالب (-)')}</SelectItem>
                      <SelectItem value="Unknown" className="focus:bg-slate-800 focus:text-white">{t('obgyn.anc.rh.unknown', 'غير معروف')}</SelectItem>
                    </SelectContent>
                  </Select>

                  {care.partnerRhFactor === 'Negative' && (
                    <span className="text-green-400 text-sm font-bold">{t('obgyn.anc.rh.noRisk', '✅ الخطر قد زال — الجنين سيكون Rh سالب')}</span>
                  )}
                </div>

                {/* Anti-D Tracking */}
                {care.rhIncompatible && (
                  <div className="flex items-center gap-4 mt-3 flex-wrap">
                    <div className={`flex items-center gap-2 px-3 py-2 rounded-lg border ${care.antiDWeek28Given ? 'bg-green-900/30 border-green-500/40 text-green-400' : 'bg-red-900/20 border-red-500/30 text-red-400'}`}>
                      <span>{care.antiDWeek28Given ? '✅' : '❌'}</span>
                      <span className="text-sm font-medium">{t('obgyn.anc.rh.antiDWeek28', 'Anti-D الأسبوع 28')}</span>
                      {!care.antiDWeek28Given && (
                        <Button size="sm" onClick={() => handleRecordAntiD('week28')} className="bg-red-600 hover:bg-red-500 text-white text-xs h-7 px-2 mr-1">
                          {t('obgyn.anc.btn.recordInjection', 'تسجيل الحقنة')}
                        </Button>
                      )}
                    </div>
                    <div className={`flex items-center gap-2 px-3 py-2 rounded-lg border ${care.antiDPostpartumGiven ? 'bg-green-900/30 border-green-500/40 text-green-400' : 'bg-slate-800 border-slate-600 text-slate-400'}`}>
                      <span>{care.antiDPostpartumGiven ? '✅' : '⏳'}</span>
                      <span className="text-sm font-medium">{t('obgyn.anc.rh.antiDPostpartum', 'Anti-D بعد الولادة')}</span>
                      {!care.antiDPostpartumGiven && care.status === 'ACTIVE' && (
                        <Button size="sm" onClick={() => handleRecordAntiD('postpartum')} className="bg-slate-700 hover:bg-slate-600 text-white text-xs h-7 px-2 mr-1">
                          {t('obgyn.anc.btn.record', 'تسجيل')}
                        </Button>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Pregnancy Summary */}
        <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
          <Card className="bg-transparent border border-pink-500/30 text-center">
            <CardContent className="p-4">
              <div className="text-3xl font-bold text-pink-400">{care.currentGestationalWeek}</div>
              <div className="text-xs text-slate-400 mt-1">{t('obgyn.anc.summary.gestationalWeek', 'أسبوع الحمل')}</div>
            </CardContent>
          </Card>
          <Card className="bg-transparent border border-sky-500/30 text-center">
            <CardContent className="p-4">
              <div className="text-xl font-bold text-sky-400">{care.daysToEDD && care.daysToEDD > 0 ? care.daysToEDD : 0}</div>
              <div className="text-xs text-slate-400 mt-1">{t('obgyn.anc.summary.daysToEdd', 'يوم للولادة')}</div>
            </CardContent>
          </Card>
          <Card className="bg-transparent border border-slate-700 text-center">
            <CardContent className="p-4">
              <div className="text-xl font-bold text-white">{new Date(care.eddDate).toLocaleDateString(i18n.language)}</div>
              <div className="text-xs text-slate-400 mt-1">{t('obgyn.anc.summary.eddDate', 'تاريخ الولادة المتوقع')}</div>
            </CardContent>
          </Card>
          <Card className="bg-transparent border border-slate-700 text-center">
            <CardContent className="p-4">
              <div className="text-xl font-bold text-white">G{care.gravida} P{care.para}</div>
              <div className="text-xs text-slate-400 mt-1">{t('obgyn.anc.summary.obstetricHistory', 'التاريخ الولادي')}</div>
            </CardContent>
          </Card>
          <Card className={`bg-transparent border text-center ${riskColors[care.riskLevel]}`}>
            <CardContent className="p-4">
              <div className="text-xl font-bold">
                {care.riskLevel === 'LOW' ? t('obgyn.anc.risk.low', 'منخفض') : care.riskLevel === 'MEDIUM' ? t('obgyn.anc.risk.medium', 'متوسط') : t('obgyn.anc.risk.high', 'عالي')}
              </div>
              <div className="text-xs text-slate-400 mt-1">{t('obgyn.anc.summary.riskLevel', 'مستوى الخطورة')}</div>
            </CardContent>
          </Card>
        </div>

        {/* Visits Section */}
        <Card className="bg-transparent border border-slate-700 text-slate-100">
          <CardHeader className="flex flex-row items-center justify-between">
            <CardTitle className="text-white">{t('obgyn.anc.visits.title', 'زيارات المتابعة')} ({care.visits?.length || 0})</CardTitle>
            {care.status === 'ACTIVE' && (
              <Button onClick={() => setShowVisitForm(!showVisitForm)} className="bg-pink-600 hover:bg-pink-500 text-white">
                {showVisitForm ? t('obgyn.anc.btn.cancel', 'إلغاء') : t('obgyn.anc.btn.newVisit', '+ زيارة جديدة')}
              </Button>
            )}
          </CardHeader>
          <CardContent className="space-y-4">
            {/* New Visit Form */}
            {showVisitForm && (
              <div className="bg-slate-900/60 p-4 rounded-lg border border-pink-500/30 space-y-4">
                <h4 className="font-bold text-pink-400">{t('obgyn.anc.visits.visitData', 'بيانات الزيارة')}</h4>
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                  <div className="space-y-1">
                    <Label className="text-slate-400">{t('obgyn.anc.visits.maternalWeight', 'وزن الأم (كجم)')}</Label>
                    <Input type="number" step="0.1" value={visitWeight} onChange={e => setVisitWeight(e.target.value ? Number(e.target.value) : '')} className="bg-slate-950 border-slate-700 text-white" />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-slate-400">{t('obgyn.anc.visits.systolicBp', 'الضغط الانقباضي')}</Label>
                    <Input type="number" value={bpSys} onChange={e => setBpSys(e.target.value ? Number(e.target.value) : '')} className="bg-slate-950 border-slate-700 text-white" />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-slate-400">{t('obgyn.anc.visits.diastolicBp', 'الضغط الانبساطي')}</Label>
                    <Input type="number" value={bpDia} onChange={e => setBpDia(e.target.value ? Number(e.target.value) : '')} className="bg-slate-950 border-slate-700 text-white" />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-slate-400">{t('obgyn.anc.visits.fundalHeight', 'ارتفاع الرحم (سم)')}</Label>
                    <Input type="number" step="0.5" value={fundalHeight} onChange={e => setFundalHeight(e.target.value ? Number(e.target.value) : '')} className="bg-slate-950 border-slate-700 text-white" />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-slate-400">{t('obgyn.anc.visits.fetalHeartRate', 'نبض الجنين')}</Label>
                    <Input type="number" value={fhr} onChange={e => setFhr(e.target.value ? Number(e.target.value) : '')} className="bg-slate-950 border-slate-700 text-white" />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-slate-400">{t('obgyn.anc.visits.fetalMovement', 'حركة الجنين')}</Label>
                    <Select value={fetalMovement ? 'YES' : 'NO'} onValueChange={v => setFetalMovement(v === 'YES')}>
                      <SelectTrigger className="bg-slate-950 border-slate-700 text-white"><SelectValue /></SelectTrigger>
                      <SelectContent className="bg-slate-900 border-slate-700 text-white">
                        <SelectItem value="YES" className="focus:bg-slate-800 focus:text-white">{t('obgyn.anc.yes', 'نعم')}</SelectItem>
                        <SelectItem value="NO" className="focus:bg-slate-800 focus:text-white">{t('obgyn.anc.no', 'لا')}</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1">
                    <Label className="text-slate-400">{t('obgyn.anc.visits.fetalPresentation', 'وضع الجنين')}</Label>
                    <Select value={presentation || 'none'} onValueChange={v => setPresentation(v === 'none' ? '' : v)}>
                      <SelectTrigger className="bg-slate-950 border-slate-700 text-white"><SelectValue /></SelectTrigger>
                      <SelectContent className="bg-slate-900 border-slate-700 text-white">
                        <SelectItem value="none" className="focus:bg-slate-800 focus:text-white">—</SelectItem>
                        <SelectItem value="Cephalic" className="focus:bg-slate-800 focus:text-white">{t('obgyn.anc.visits.presentations.cephalic', 'رأسي (Cephalic)')}</SelectItem>
                        <SelectItem value="Breech" className="focus:bg-slate-800 focus:text-white">{t('obgyn.anc.visits.presentations.breech', 'مقعدي (Breech)')}</SelectItem>
                        <SelectItem value="Transverse" className="focus:bg-slate-800 focus:text-white">{t('obgyn.anc.visits.presentations.transverse', 'عرضي (Transverse)')}</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1">
                    <Label className="text-slate-400">{t('obgyn.anc.visits.hemoglobin', 'هيموجلوبين (g/dL)')}</Label>
                    <Input type="number" step="0.1" value={hemoglobin} onChange={e => setHemoglobin(e.target.value ? Number(e.target.value) : '')} className="bg-slate-950 border-slate-700 text-white" />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-slate-400">{t('obgyn.anc.visits.urineProtein', 'بروتين البول')}</Label>
                    <Select value={urineProtein} onValueChange={setUrineProtein}>
                      <SelectTrigger className="bg-slate-950 border-slate-700 text-white"><SelectValue /></SelectTrigger>
                      <SelectContent className="bg-slate-900 border-slate-700 text-white">
                        {['Nil', 'Trace', '+', '++', '+++'].map(v => (
                          <SelectItem key={v} value={v} className="focus:bg-slate-800 focus:text-white">
                            {v === 'Nil' ? t('obgyn.anc.lab.value.nil', 'Nil') : v === 'Trace' ? t('obgyn.anc.lab.value.trace', 'Trace') : v}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1">
                    <Label className="text-slate-400">{t('obgyn.anc.visits.urineGlucose', 'نسبة السكر بالبول')}</Label>
                    <Select value={urineGlucose} onValueChange={setUrineGlucose}>
                      <SelectTrigger className="bg-slate-950 border-slate-700 text-white"><SelectValue /></SelectTrigger>
                      <SelectContent className="bg-slate-900 border-slate-700 text-white">
                        {['Nil', 'Trace', '+', '++', '+++'].map(v => (
                          <SelectItem key={v} value={v} className="focus:bg-slate-800 focus:text-white">
                            {v === 'Nil' ? t('obgyn.anc.lab.value.nil', 'Nil') : v === 'Trace' ? t('obgyn.anc.lab.value.trace', 'Trace') : v}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1">
                    <Label className="text-slate-400">{t('obgyn.anc.visits.edema', 'وذمة (Edema)')}</Label>
                    <Select value={edema ? 'YES' : 'NO'} onValueChange={v => setEdema(v === 'YES')}>
                      <SelectTrigger className="bg-slate-950 border-slate-700 text-white"><SelectValue /></SelectTrigger>
                      <SelectContent className="bg-slate-900 border-slate-700 text-white">
                        <SelectItem value="NO" className="focus:bg-slate-800 focus:text-white">{t('obgyn.anc.no', 'لا')}</SelectItem>
                        <SelectItem value="YES" className="focus:bg-slate-800 focus:text-white">{t('obgyn.anc.yes', 'نعم')}</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1">
                    <Label className="text-slate-400">{t('obgyn.anc.visits.nextVisit', 'الزيارة القادمة')}</Label>
                    <Input type="date" value={nextVisitDate} onChange={e => setNextVisitDate(e.target.value)} className="bg-slate-955 border-slate-700 text-white" />
                  </div>
                </div>
                {/* Ultrasound Biometry & GDM Screening (OB-Wave 2) */}
                <div className="border-t border-slate-700/70 pt-3 space-y-2">
                  <div className="flex items-center justify-between flex-wrap gap-2">
                    <h5 className="text-xs font-bold text-sky-400">
                      قياسات السونار الجنيني (Biometry) وفحص سكري الحمل (GDM)
                    </h5>
                    {previewHadlockEfw !== null && (
                      <span className="px-2.5 py-0.5 rounded-full bg-sky-500/20 border border-sky-500/40 text-sky-300 text-xs font-bold">
                        وزن الجنين التقديري (Hadlock IV): {previewHadlockEfw} جم
                      </span>
                    )}
                  </div>
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                    <div className="space-y-1">
                      <Label className="text-slate-400 text-xs">BPD (مم)</Label>
                      <Input type="number" step="0.1" value={bpdMm} onChange={e => setBpdMm(e.target.value ? Number(e.target.value) : '')} className="bg-slate-950 border-slate-700 text-white" />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-slate-400 text-xs">HC (مم)</Label>
                      <Input type="number" step="0.1" value={hcMm} onChange={e => setHcMm(e.target.value ? Number(e.target.value) : '')} className="bg-slate-950 border-slate-700 text-white" />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-slate-400 text-xs">AC (مم)</Label>
                      <Input type="number" step="0.1" value={acMm} onChange={e => setAcMm(e.target.value ? Number(e.target.value) : '')} className="bg-slate-950 border-slate-700 text-white" />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-slate-400 text-xs">FL (مم)</Label>
                      <Input type="number" step="0.1" value={flMm} onChange={e => setFlMm(e.target.value ? Number(e.target.value) : '')} className="bg-slate-950 border-slate-700 text-white" />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-slate-400 text-xs">مؤشر السائل AFI (سم)</Label>
                      <Input type="number" step="0.1" value={afiCm} onChange={e => setAfiCm(e.target.value ? Number(e.target.value) : '')} className="bg-slate-950 border-slate-700 text-white" />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-slate-400 text-xs">موضع المشيمة</Label>
                      <Select value={placentaPosition || 'none'} onValueChange={v => setPlacentaPosition(v === 'none' ? '' : v)}>
                        <SelectTrigger className="bg-slate-950 border-slate-700 text-white"><SelectValue /></SelectTrigger>
                        <SelectContent className="bg-slate-900 border-slate-700 text-white">
                          <SelectItem value="none">—</SelectItem>
                          <SelectItem value="FUNDAL">قمية (طبيعية)</SelectItem>
                          <SelectItem value="ANTERIOR">أمامية</SelectItem>
                          <SelectItem value="POSTERIOR">خلفية</SelectItem>
                          <SelectItem value="LOW_LYING">منخفضة</SelectItem>
                          <SelectItem value="PREVIA">متقدمة (Previa)</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-1">
                      <Label className="text-slate-400 text-xs">سكر صائم (mg/dL)</Label>
                      <Input type="number" step="0.1" value={fastingGlucoseMgDl} onChange={e => setFastingGlucoseMgDl(e.target.value ? Number(e.target.value) : '')} className="bg-slate-950 border-slate-700 text-white" />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-slate-400 text-xs">OGTT 2h (mg/dL)</Label>
                      <Input type="number" step="0.1" value={ogtt2hMgDl} onChange={e => setOgtt2hMgDl(e.target.value ? Number(e.target.value) : '')} className="bg-slate-950 border-slate-700 text-white" />
                    </div>
                  </div>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <Label className="text-slate-400">{t('obgyn.anc.visits.complaints', 'شكاوى المريضة')}</Label>
                    <Input value={complaints} onChange={e => setComplaints(e.target.value)} placeholder={t('obgyn.anc.visits.complaintsPlaceholder', 'أي شكاوى...')} className="bg-slate-950 border-slate-700 text-white" />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-slate-400">{t('obgyn.anc.visits.doctorNotes', 'ملاحظات الطبيب')}</Label>
                    <Input value={visitNotes} onChange={e => setVisitNotes(e.target.value)} placeholder={t('obgyn.anc.visits.notesPlaceholder', 'ملاحظات...')} className="bg-slate-950 border-slate-700 text-white" />
                  </div>
                </div>
                <Button onClick={handleAddVisit} className="bg-pink-600 hover:bg-pink-500 text-white w-full">{t('obgyn.anc.btn.saveVisit', 'حفظ الزيارة')}</Button>
              </div>
            )}

            {/* Fetal Growth Curve (Hadlock P10/P50/P90) */}
            <FetalGrowthChart visits={care.visits || []} />

            {/* Visits Table */}
            {care.visits && care.visits.length > 0 ? (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-slate-700 text-slate-400">
                      <th className="py-2 px-3 text-right">{t('obgyn.anc.table.week', 'الأسبوع')}</th>
                      <th className="py-2 px-3 text-right">{t('obgyn.anc.table.date', 'التاريخ')}</th>
                      <th className="py-2 px-3 text-right">{t('obgyn.anc.table.weight', 'الوزن')}</th>
                      <th className="py-2 px-3 text-right">{t('obgyn.anc.table.bp', 'الضغط')}</th>
                      <th className="py-2 px-3 text-right">{t('obgyn.anc.table.fundalHeight', 'ارتفاع الرحم')}</th>
                      <th className="py-2 px-3 text-right">{t('obgyn.anc.table.fhr', 'نبض الجنين')}</th>
                      <th className="py-2 px-3 text-right">{t('obgyn.anc.table.movement', 'الحركة')}</th>
                      <th className="py-2 px-3 text-right">{t('obgyn.anc.table.hb', 'Hb')}</th>
                      <th className="py-2 px-3 text-right">EFW / AFI</th>
                      <th className="py-2 px-3 text-right">الإنذارات</th>
                      <th className="py-2 px-3 text-right">{t('obgyn.anc.table.notes', 'ملاحظات')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {care.visits.map(v => (
                      <tr key={v.id} className="border-b border-slate-800 hover:bg-slate-800/50">
                        <td className="py-2 px-3 font-bold text-pink-400">{t('obgyn.anc.weekAbbreviation', 'W')}{v.gestationalWeek}</td>
                        <td className="py-2 px-3 text-slate-300">{new Date(v.visitDate).toLocaleDateString(i18n.language)}</td>
                        <td className="py-2 px-3 text-white">{v.weight ? `${v.weight}${t('obgyn.anc.unit.kg', ' كجم')}` : '—'}</td>
                        <td className="py-2 px-3 text-white">{v.bloodPressureSys && v.bloodPressureDia ? `${v.bloodPressureSys}/${v.bloodPressureDia}` : '—'}</td>
                        <td className="py-2 px-3 text-white">{v.fundalHeight ? `${v.fundalHeight}${t('obgyn.anc.unit.cm', ' سم')}` : '—'}</td>
                        <td className="py-2 px-3 text-white">{v.fetalHeartRate ? `${v.fetalHeartRate}${t('obgyn.anc.unit.bpm', ' bpm')}` : '—'}</td>
                        <td className="py-2 px-3">{v.fetalMovement === true ? <span className="text-green-400">✓</span> : v.fetalMovement === false ? <span className="text-red-400">✗</span> : '—'}</td>
                        <td className="py-2 px-3 text-white">{v.hemoglobin || '—'}</td>
                        <td className="py-2 px-3 text-sky-300 text-xs">
                          {v.efwGrams ? `${v.efwGrams}g` : '—'}
                          {v.afiCm ? ` / ${v.afiCm}cm` : ''}
                        </td>
                        <td className="py-2 px-3 text-xs">
                          {Array.isArray(v.cdssAlertsJson) && v.cdssAlertsJson.length > 0 ? (
                            <span className="px-2 py-0.5 rounded bg-rose-500/20 text-rose-300 font-bold">
                              {v.cdssAlertsJson.length} تنبيه
                            </span>
                          ) : (
                            <span className="text-emerald-400">طبيعي</span>
                          )}
                        </td>
                        <td className="py-2 px-3 text-slate-400 max-w-[200px] truncate">{v.notes || v.complaints || '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="text-center text-slate-500 py-8">{t('obgyn.anc.visits.emptyState', 'لا توجد زيارات متابعة مسجلة بعد.')}</p>
            )}
          </CardContent>
        </Card>
        {showAncCardPrint && (
          <AntenatalCardPrintModal
            care={care}
            onClose={() => setShowAncCardPrint(false)}
          />
        )}
      </div>
    );
  }

  // === Patient Cares List ===
  return (
    <div className="container mx-auto p-6 space-y-6" dir={isRtl ? "rtl" : "ltr"}>
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold text-white">{t('obgyn.anc.list.title', 'سجلات الحمل')}</h1>
        <div className="flex gap-2">
          <Button onClick={() => setShowNewCareForm(!showNewCareForm)} className="bg-pink-600 hover:bg-pink-500 text-white">
            {showNewCareForm ? t('obgyn.anc.btn.cancel', 'إلغاء') : t('obgyn.anc.btn.newCare', '+ تسجيل حمل جديد')}
          </Button>
          <Button variant="secondary" onClick={() => navigate(-1)} className="bg-slate-800 text-slate-200 hover:bg-slate-700">{t('obgyn.anc.btn.back', 'رجوع')}</Button>
        </div>
      </div>

      {/* New Care Form */}
      {showNewCareForm && (
        <Card className="bg-transparent border border-pink-500/30 text-slate-100">
          <CardHeader><CardTitle className="text-pink-400">{t('obgyn.anc.create.title', 'تسجيل حمل جديد')}</CardTitle></CardHeader>
          <CardContent className="space-y-4">
            {!patientId && (
              <div className="space-y-1 relative">
                <Label className="text-slate-400">{t('obgyn.anc.create.patientSearchLabel', 'المريضة * — ابحث بالاسم أو رقم الملف')}</Label>
                {selectedPatientInfo ? (
                  <div className="flex items-center gap-2 bg-slate-900 border border-pink-500/30 rounded-lg px-3 py-2">
                    <span className="text-white font-bold text-sm flex-1">{selectedPatientInfo.fullName}</span>
                    <span className="text-xs text-slate-400 font-mono">MRN: {selectedPatientInfo.mrn}</span>
                    <button type="button" onClick={clearSelectedPatient} className="text-rose-400 hover:text-rose-300 text-xs bg-slate-800 px-2 py-1 rounded">✕</button>
                  </div>
                ) : (
                  <Input
                    value={patientSearch}
                    onChange={(e) => searchPatients(e.target.value)}
                    placeholder={t('obgyn.anc.create.patientSearchPlaceholder', 'ابحث عن المريضة بالاسم أو رقم الملف أو الهاتف...')}
                    className="bg-slate-900 border-slate-700 text-white"
                    autoComplete="off"
                  />
                )}
                {showPatientResults && patientSearchResults.length > 0 && (
                  <div className="absolute top-full left-0 right-0 mt-1 bg-slate-900 border border-slate-600 rounded-xl shadow-2xl z-40 max-h-48 overflow-y-auto">
                    {patientSearchResults.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => selectPatient(p)}
                        className="w-full text-right px-3 py-2.5 hover:bg-pink-900/20 border-b border-slate-800/50 last:border-0 flex items-center justify-between gap-2 transition-colors text-sm"
                      >
                        <span className="text-white font-bold truncate">{p.fullName}</span>
                        <span className="text-[11px] text-slate-400 font-mono">{p.mrn}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
              <div className="space-y-1">
                <Label className="text-slate-400">{t('obgyn.anc.create.lmpDate', 'تاريخ آخر دورة (LMP) *')}</Label>
                <Input type="date" value={lmpDate} onChange={e => setLmpDate(e.target.value)} className="bg-slate-900 border-slate-700 text-white" />
              </div>
              <div className="space-y-1">
                <Label className="text-slate-400">{t('obgyn.anc.create.gravida', 'عدد مرات الحمل (Gravida)')}</Label>
                <Input type="number" min={1} value={gravida} onChange={e => setGravida(Number(e.target.value))} className="bg-slate-900 border-slate-700 text-white" />
              </div>
              <div className="space-y-1">
                <Label className="text-slate-400">{t('obgyn.anc.create.para', 'الولادات السابقة (Para)')}</Label>
                <Input type="number" min={0} value={para} onChange={e => setPara(Number(e.target.value))} className="bg-slate-900 border-slate-700 text-white" />
              </div>
              <div className="space-y-1">
                <Label className="text-slate-400">{t('obgyn.anc.create.bloodGroup', 'فصيلة الدم')}</Label>
                <Select value={bloodGroup || 'none'} onValueChange={v => setBloodGroup(v === 'none' ? '' : v)}>
                  <SelectTrigger className="bg-slate-900 border-slate-700 text-white"><SelectValue /></SelectTrigger>
                  <SelectContent className="bg-slate-900 border-slate-700 text-white">
                    <SelectItem value="none" className="focus:bg-slate-800 focus:text-white">—</SelectItem>
                    {['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'].map(g => (
                      <SelectItem key={g} value={g} className="focus:bg-slate-800 focus:text-white">{g}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label className="text-slate-400">{t('obgyn.anc.create.rhFactor', 'عامل Rh (الأم)')}</Label>
                <Select value={rhFactor || 'none'} onValueChange={v => setRhFactor(v === 'none' ? '' : v)}>
                  <SelectTrigger className="bg-slate-900 border-slate-700 text-white"><SelectValue /></SelectTrigger>
                  <SelectContent className="bg-slate-900 border-slate-700 text-white">
                    <SelectItem value="none" className="focus:bg-slate-800 focus:text-white">—</SelectItem>
                    <SelectItem value="Positive" className="focus:bg-slate-800 focus:text-white">{t('obgyn.anc.rh.positive', 'موجب (+)')}</SelectItem>
                    <SelectItem value="Negative" className="focus:bg-slate-800 focus:text-white">{t('obgyn.anc.rh.negative', 'سالب (-)')}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label className="text-slate-400">{t('obgyn.anc.create.partnerRh', 'عامل Rh (الزوج)')}</Label>
                <Select value={partnerRhFactor || 'none'} onValueChange={v => setPartnerRhFactor(v === 'none' ? '' : v)}>
                  <SelectTrigger className="bg-slate-900 border-slate-700 text-white"><SelectValue /></SelectTrigger>
                  <SelectContent className="bg-slate-900 border-slate-700 text-white">
                    <SelectItem value="none" className="focus:bg-slate-800 focus:text-white">{t('obgyn.anc.rh.notSpecified', 'غير محدد')}</SelectItem>
                    <SelectItem value="Positive" className="focus:bg-slate-800 focus:text-white">{t('obgyn.anc.rh.positive', 'موجب (+)')}</SelectItem>
                    <SelectItem value="Negative" className="focus:bg-slate-800 focus:text-white">{t('obgyn.anc.rh.negative', 'سالب (-)')}</SelectItem>
                    <SelectItem value="Unknown" className="focus:bg-slate-800 focus:text-white">{t('obgyn.anc.rh.unknown', 'غير معروف')}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label className="text-slate-400">{t('obgyn.anc.create.riskLevel', 'مستوى الخطورة')}</Label>
                <Select value={riskLevel} onValueChange={setRiskLevel}>
                  <SelectTrigger className="bg-slate-900 border-slate-700 text-white"><SelectValue /></SelectTrigger>
                  <SelectContent className="bg-slate-900 border-slate-700 text-white">
                    <SelectItem value="LOW" className="focus:bg-slate-800 focus:text-white">{t('obgyn.anc.risk.low', 'منخفض')}</SelectItem>
                    <SelectItem value="MEDIUM" className="focus:bg-slate-800 focus:text-white">{t('obgyn.anc.risk.medium', 'متوسط')}</SelectItem>
                    <SelectItem value="HIGH" className="focus:bg-slate-800 focus:text-white">{t('obgyn.anc.risk.high', 'عالي')}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label className="text-slate-400">{t('obgyn.anc.create.riskFactors', 'عوامل الخطورة')}</Label>
                <Input value={riskFactors} onChange={e => setRiskFactors(e.target.value)} placeholder={t('obgyn.anc.create.riskFactorsPlaceholder', 'سكري حمل، ضغط مرتفع...')} className="bg-slate-900 border-slate-700 text-white" />
              </div>
            </div>

            {/* Rh Warning in Form */}
            {rhFactor === 'Negative' && (
              <div className="bg-amber-950/30 border border-amber-500/40 rounded-lg p-3 text-amber-300 text-sm">
                {t('obgyn.anc.create.rhWarning', '⚠️ الأم Rh سالب — سيتم رفع مستوى الخطورة تلقائياً وإرسال تنبيهات سريرية للطبيب.')}
              </div>
            )}

            <Button onClick={handleCreateCare} className="bg-pink-600 hover:bg-pink-500 text-white w-full font-bold">{t('obgyn.anc.btn.submitCare', 'تسجيل الحمل')}</Button>
          </CardContent>
        </Card>
      )}

      {/* Cares List */}
      {cares.length > 0 ? (
        <div className="space-y-3">
          {cares.map(c => (
            <Card key={c.id} className={`bg-transparent border cursor-pointer hover:border-pink-500/50 transition-colors ${c.status === 'ACTIVE' ? 'border-pink-500/30' : 'border-slate-700'}`} onClick={() => navigate(`/obgyn/anc?careId=${c.id}`, { replace: true })}>
              <CardContent className="p-4 flex items-center justify-between">
                <div className="flex items-center gap-4">
                  <div className={`px-3 py-1 rounded-full text-xs font-bold border ${c.status === 'ACTIVE' ? riskColors[c.riskLevel] : 'text-slate-500 bg-slate-800 border-slate-700'}`}>
                    {statusLabels[c.status] || c.status}
                  </div>
                  <div>
                    <div className="text-white font-bold flex items-center gap-2 flex-wrap">
                      {c.patient?.fullName && <span>{c.patient.fullName}</span>}
                      {c.patient?.mrn && <span className="text-xs text-slate-400 font-mono">({c.patient.mrn})</span>}
                      <span className="text-pink-400 font-mono text-sm">G{c.gravida} P{c.para}</span>
                      {c.rhFactor === 'Negative' && <span className="text-red-400 text-xs">{t('obgyn.anc.list.rhNegativeLabel', '🔴 Rh-')}</span>}
                    </div>
                    <div className="text-xs text-slate-400">LMP: {new Date(c.lmpDate).toLocaleDateString(i18n.language)} — EDD: {new Date(c.eddDate).toLocaleDateString(i18n.language)}</div>
                  </div>
                </div>
                <div className="text-sm text-slate-400">{c._count?.visits || 0}{t('obgyn.anc.list.visitsCount', ' زيارات')}</div>
              </CardContent>
            </Card>
          ))}
        </div>
      ) : !showNewCareForm ? (
        <div className="text-center py-12 text-slate-500">
          <p className="text-lg mb-2">
            {patientId
              ? t('obgyn.anc.list.emptyState', 'لا توجد سجلات حمل لهذه المريضة.')
              : t('obgyn.anc.list.activeEmptyState', 'لا توجد حالات حمل نشطة مسجلة حالياً.')}
          </p>
          <Button onClick={() => setShowNewCareForm(true)} className="bg-pink-600 hover:bg-pink-500 text-white">{t('obgyn.anc.btn.newCare', 'تسجيل حمل جديد')}</Button>
        </div>
      ) : null}
    </div>
  );
}
