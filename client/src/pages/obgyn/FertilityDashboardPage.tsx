import {ConsentChoice} from './components/ObSafety';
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
import { Dna, Printer, Settings2, Snowflake } from 'lucide-react';
import {
  IvfCycleWorkspaceModal,
  type IvfWorkspaceCycle,
} from './components/IvfCycleWorkspaceModal';
import { IvfCyclePrintModal } from './components/IvfCyclePrintModal';
import { CryoBankPanel } from './components/CryoBankPanel';

// ============ Types ============

interface FertilityCase {
  id: number;
  femalePatientId: number;
  malePatientId?: number;
  infertilityType: string;
  diagnosis?: string;
  durationYears?: number;
  previousTreatments?: string;
  amhLevel?: number;
  fshLevel?: number;
  lhLevel?: number;
  status: string;
  notes?: string;
  createdAt: string;
  femalePatient?: { id: number; fullName: string; mrn: string; dateOfBirth?: string };
  malePatient?: { id: number; fullName: string; mrn: string; dateOfBirth?: string };
  hospital?: { displayNameAr?: string | null; nameAr?: string | null; nameEn?: string | null };
  cycles: IVFCycle[];
   
  semenAnalyses?: any[];
   
  andrologyVisits?: any[];
  _count?: { cycles: number; semenAnalyses?: number };
}

interface IVFCycle extends IvfWorkspaceCycle {
  id: number;
  cycleNumber: number;
  cycleType: string;
  protocol?: string;
  startDate: string;
  stimulationDays?: number;
  eggRetrievalDate?: string;
  eggsRetrieved?: number;
  eggsMatureMII?: number;
  eggsFertilized2PN?: number;
  eggsMature?: number;
  eggsFertilized?: number;
  embryosDay3?: number;
  embryosDay5?: number;
  transferDate?: string;
  embryosTransferred?: number;
  embryosFrozen?: number;
  endometrialThickness?: number;
  betaHCGDate?: string;
  betaHCGResult?: number;
  pregnancyResult: string;
  cancelReason?: string;
  notes?: string;
   
  embryos: any[];
   
  medications: any[];
}

// ============ Component ============

export default function FertilityDashboardPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const patientId = searchParams.get('patientId');
  const caseId = searchParams.get('caseId');

  const { t, i18n } = useTranslation();
  const isRtl = i18n.language === 'ar';

  // ============ Labels ============

  const infertilityLabels: Record<string, string> = {
    MALE_FACTOR: t('obgyn.fertility.infertilityLabels.maleFactor', 'عامل ذكوري'),
    FEMALE_FACTOR: t('obgyn.fertility.infertilityLabels.femaleFactor', 'عامل أنثوي'),
    COMBINED: t('obgyn.fertility.infertilityLabels.combined', 'عامل مشترك'),
    UNEXPLAINED: t('obgyn.fertility.infertilityLabels.unexplained', 'غير مفسر'),
  };

  const cycleTypeLabels: Record<string, string> = {
    IVF: t('obgyn.fertility.cycleTypeLabels.ivf', 'أطفال أنابيب (IVF)'),
    ICSI: t('obgyn.fertility.cycleTypeLabels.icsi', 'حقن مجهري (ICSI)'),
    IUI: t('obgyn.fertility.cycleTypeLabels.iui', 'تلقيح صناعي (IUI)'),
    FET: t('obgyn.fertility.cycleTypeLabels.fet', 'نقل أجنة مجمدة (FET)'),
    EGG_FREEZING: t('obgyn.fertility.cycleTypeLabels.eggFreezing', 'تجميد بويضات'),
  };

  const resultLabels: Record<string, string> = {
    PENDING: t('obgyn.fertility.resultLabels.pending', 'في الانتظار'),
    POSITIVE: t('obgyn.fertility.resultLabels.positive', 'إيجابي (حمل) 🎉'),
    NEGATIVE: t('obgyn.fertility.resultLabels.negative', 'سلبي'),
    BIOCHEMICAL: t('obgyn.fertility.resultLabels.biochemical', 'حمل كيميائي'),
    ECTOPIC: t('obgyn.fertility.resultLabels.ectopic', 'حمل خارج الرحم'),
    MISCARRIAGE: t('obgyn.fertility.resultLabels.miscarriage', 'إجهاض'),
  };

  const embryoStatusLabels: Record<string, string> = {
    DEVELOPING: t('obgyn.fertility.embryoStatusLabels.developing', 'قيد التطور'),
    TRANSFERRED: t('obgyn.fertility.embryoStatusLabels.transferred', 'تم الترجيع'),
    FROZEN: t('obgyn.fertility.embryoStatusLabels.frozen', 'مجمد ❄️'),
    THAWED: t('obgyn.fertility.embryoStatusLabels.thawed', 'مذاب'),
    DISCARDED: t('obgyn.fertility.embryoStatusLabels.discarded', 'تم التخلص'),
    DONATED: t('obgyn.fertility.embryoStatusLabels.donated', 'تبرع'),
  };

  const statusLabels: Record<string, string> = {
    ACTIVE: t('obgyn.fertility.statusLabels.active', 'نشط'),
    SUCCESSFUL: t('obgyn.fertility.statusLabels.successful', 'ناجح 🎉'),
    DISCONTINUED: t('obgyn.fertility.statusLabels.discontinued', 'متوقف'),
    REFERRED: t('obgyn.fertility.statusLabels.referred', 'محول'),
  };

  const [fertCase, setFertCase] = useState<FertilityCase | null>(null);
  const [cases, setCases] = useState<FertilityCase[]>([]);
  const [loading, setLoading] = useState(true);
  const [showNewCaseForm, setShowNewCaseForm] = useState(false);
  const [showNewCycleForm, setShowNewCycleForm] = useState(false);
  const [selectedCycle, setSelectedCycle] = useState<IVFCycle | null>(null);
  const [workspaceCycle, setWorkspaceCycle] = useState<IVFCycle | null>(null);
  const [printCycle, setPrintCycle] = useState<IVFCycle | null>(null);
  const [activeTab, setActiveTab] = useState<'CASES' | 'CRYO'>('CASES');
  const [labKpis, setLabKpis] = useState<{
    totalCycles: number;
    avgMaturationRatePct: number | null;
    avgFertilizationRatePct: number | null;
    avgBlastulationRatePct: number | null;
    clinicalPregnancyRatePct: number | null;
    freezeAllRatePct: number | null;
    highOhssCount: number;
  } | null>(null);

  // Case Form
  const [selectedFemaleId, setSelectedFemaleId] = useState<number | ''>('');
  const [femalePatientInfo, setFemalePatientInfo] = useState<{ fullName: string; mrn: string } | null>(null);
  const [femaleSearch, setFemaleSearch] = useState('');
  const [femaleSearchResults, setFemaleSearchResults] = useState<Array<{ id: number; fullName: string; mrn: string; phone?: string }>>([]);
  const [showFemaleResults, setShowFemaleResults] = useState(false);

  const [malePatientId, setMalePatientId] = useState<number | ''>('');
  const [malePatientInfo, setMalePatientInfo] = useState<{ fullName: string; mrn: string } | null>(null);
  const [maleSearch, setMaleSearch] = useState('');
   
  const [maleSearchResults, setMaleSearchResults] = useState<any[]>([]);
  const [showMaleResults, setShowMaleResults] = useState(false);
  const [infertilityType, setInfertilityType] = useState('UNEXPLAINED');
  const [diagnosis, setDiagnosis] = useState('');
  const [durationYears, setDurationYears] = useState<number | ''>('');
  const [amhLevel, setAmhLevel] = useState<number | ''>('');
  const [fshLevel, setFshLevel] = useState<number | ''>('');

  // Cycle Form
  const [cycleType, setCycleType] = useState('ICSI');
  const [protocol, setProtocol] = useState('');
  const [startDate, setStartDate] = useState('');

  useEffect(() => {
    if (caseId) {
      loadCase(Number(caseId));
    } else if (patientId) {
      setFertCase(null);
      loadPatientCases(Number(patientId));
    } else {
      setFertCase(null);
      loadActiveCases();
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [caseId, patientId]);

  const loadCase = async (id: number) => {
    try { setLoading(true); const res = await apiClient.get(`/obgyn/fertility/cases/${id}`); setFertCase(res.data); } 
    catch { toast.error(t('obgyn.fertility.toast.loadCaseError', 'فشل تحميل ملف العقم')); } 
    finally { setLoading(false); }
  };

  const loadPatientCases = async (pid: number) => {
    try { setLoading(true); const res = await apiClient.get(`/obgyn/fertility/cases/patient/${pid}`); setCases(res.data); } 
    catch { toast.error(t('obgyn.fertility.toast.loadPatientCasesError', 'فشل تحميل سجلات العقم')); } 
    finally { setLoading(false); }
  };

  const loadActiveCases = async () => {
    try {
      setLoading(true);
      const [casesRes, kpiRes] = await Promise.all([
        apiClient.get('/obgyn/fertility/cases'),
        apiClient.get('/obgyn/fertility/kpis/summary').catch(() => ({ data: null })),
      ]);
      setCases(casesRes.data);
      setLabKpis(kpiRes.data);
    }
    catch { toast.error(t('obgyn.fertility.toast.loadActiveCasesError', 'فشل تحميل الحالات')); }
    finally { setLoading(false); }
  };

  const searchFemalePatient = async (query: string) => {
    setFemaleSearch(query);
    if (query.trim().length < 2) {
      setFemaleSearchResults([]);
      setShowFemaleResults(false);
      return;
    }
    try {
      const res = await apiClient.get('/patients', { params: { search: query.trim(), limit: 8, gender: 'FEMALE' } });
      const items = res.data?.items || res.data?.data || [];
      setFemaleSearchResults(items);
      setShowFemaleResults(items.length > 0);
    } catch { /* ignore */ }
  };

  const selectFemalePatient = (p: { id: number; fullName: string; mrn: string }) => {
    setSelectedFemaleId(p.id);
    setFemalePatientInfo({ fullName: p.fullName, mrn: p.mrn });
    setFemaleSearch('');
    setFemaleSearchResults([]);
    setShowFemaleResults(false);
  };

  const clearFemalePatient = () => {
    setSelectedFemaleId('');
    setFemalePatientInfo(null);
    setFemaleSearch('');
  };

  const searchMalePatient = async (query: string) => {
    setMaleSearch(query);
    if (query.trim().length < 2) {
      setMaleSearchResults([]);
      setShowMaleResults(false);
      return;
    }
    try {
      const res = await apiClient.get('/patients', { params: { search: query.trim(), limit: 8, gender: 'MALE' } });
      const items = res.data?.items || res.data?.data || [];
      setMaleSearchResults(items);
      setShowMaleResults(items.length > 0);
    } catch { /* ignore */ }
  };

   
  const selectMalePatient = (p: any) => {
    setMalePatientId(p.id);
    setMalePatientInfo({ fullName: p.fullName, mrn: p.mrn });
    setMaleSearch('');
    setMaleSearchResults([]);
    setShowMaleResults(false);
  };

  const clearMalePatient = () => {
    setMalePatientId('');
    setMalePatientInfo(null);
    setMaleSearch('');
  };

  const handleCreateCase = async () => {
    const effectiveFemaleId = patientId ? Number(patientId) : selectedFemaleId;
    if (!effectiveFemaleId) return toast.error(t('obgyn.fertility.toast.patientRequired', 'يرجى تحديد المريضة'));
    try {
      const res = await apiClient.post('/obgyn/fertility/cases', {
        femalePatientId: effectiveFemaleId,
        malePatientId: malePatientId || undefined,
        infertilityType, diagnosis, durationYears: durationYears || undefined,
        amhLevel: amhLevel || undefined, fshLevel: fshLevel || undefined,
      });
      toast.success(t('obgyn.fertility.toast.createCaseSuccess', 'تم فتح ملف العقم بنجاح'));
      setShowNewCaseForm(false);
      clearFemalePatient();
      clearMalePatient();
      navigate(`/obgyn/fertility?caseId=${res.data.id}`);
     
    } catch (err: any) { toast.error(err.response?.data?.message || t('obgyn.fertility.toast.createCaseError', 'فشل إنشاء الملف')); }
  };

  const [cycleConsent,setCycleConsent]=useState("");
  const handleCreateCycle = async () => {
    if (!fertCase || !startDate) return toast.error(t('obgyn.fertility.toast.startDateRequired', 'يرجى تحديد تاريخ البدء'));
    try {
      await apiClient.post('/obgyn/fertility/cycles', {
        consentFormId:Number(cycleConsent),fertilityCaseId: fertCase.id, cycleType, protocol: protocol || undefined,
        startDate: new Date(startDate).toISOString(),
      });
      toast.success(t('obgyn.fertility.toast.createCycleSuccess', 'تم بدء دورة علاجية جديدة'));
      setShowNewCycleForm(false);
      loadCase(fertCase.id);
     
    } catch (err: any) { toast.error(err.response?.data?.message || t('obgyn.fertility.toast.createCycleError', 'فشل إنشاء الدورة')); }
  };

  const resultColors: Record<string, string> = {
    PENDING: 'text-slate-400 bg-slate-800 border-slate-600',
    POSITIVE: 'text-green-400 bg-green-900/30 border-green-500/40',
    NEGATIVE: 'text-red-400 bg-red-900/20 border-red-500/30',
    BIOCHEMICAL: 'text-amber-400 bg-amber-900/20 border-amber-500/30',
    ECTOPIC: 'text-red-400 bg-red-900/20 border-red-500/30',
    MISCARRIAGE: 'text-red-400 bg-red-900/20 border-red-500/30',
  };

  if (loading) return <div className="p-8 text-center text-slate-400">{t('obgyn.fertility.loading', 'جاري التحميل...')}</div>;

  // === Case Detail View ===
  if (fertCase) {
    return (
      <div className="container mx-auto p-6 space-y-6" dir={isRtl ? "rtl" : "ltr"}>
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-2xl font-bold text-white flex items-center gap-2">
              🧬 {t('obgyn.fertility.title', 'ملف العقم والحقن المجهري')}
            </h1>
            <p className="text-slate-400">
              {t('obgyn.fertility.femaleIcon', '👩 ')}{fertCase.femalePatient?.fullName || '—'}{t('obgyn.fertility.mrn', ' (MRN: ')}{fertCase.femalePatient?.mrn})
              {fertCase.malePatient && <>{t('obgyn.fertility.maleIcon', ' — 👨 ')}{fertCase.malePatient.fullName}{t('obgyn.fertility.mrn', ' (MRN: ')}{fertCase.malePatient.mrn})</>}
            </p>
          </div>
          <Button variant="secondary" onClick={() => navigate(patientId ? `/obgyn/fertility?patientId=${patientId}` : '/obgyn/fertility', { replace: true })} className="bg-slate-800 text-slate-200 hover:bg-slate-700">{t('obgyn.fertility.btn.back', 'رجوع')}</Button>
        </div>

        {/* Case Summary */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          <Card className="bg-transparent border border-violet-500/30 text-center">
            <CardContent className="p-4">
              <div className="text-lg font-bold text-violet-400">{infertilityLabels[fertCase.infertilityType]}</div>
              <div className="text-xs text-slate-400 mt-1">{t('obgyn.fertility.summary.infertilityType', 'نوع العقم')}</div>
            </CardContent>
          </Card>
          <Card className="bg-transparent border border-slate-700 text-center">
            <CardContent className="p-4">
              <div className="text-xl font-bold text-white">{fertCase.durationYears || '—'}{t('obgyn.fertility.unit.years', ' سنة')}</div>
              <div className="text-xs text-slate-400 mt-1">{t('obgyn.fertility.summary.duration', 'مدة عدم الإنجاب')}</div>
            </CardContent>
          </Card>
          <Card className="bg-transparent border border-sky-500/30 text-center">
            <CardContent className="p-4">
              <div className="text-xl font-bold text-sky-400">{fertCase.cycles?.length || 0}</div>
              <div className="text-xs text-slate-400 mt-1">{t('obgyn.fertility.summary.cycles', 'الدورات العلاجية')}</div>
            </CardContent>
          </Card>
          <Card className="bg-transparent border border-slate-700 text-center">
            <CardContent className="p-4">
              <div className={`text-lg font-bold ${fertCase.status === 'SUCCESSFUL' ? 'text-green-400' : 'text-white'}`}>
                {statusLabels[fertCase.status]}
              </div>
              <div className="text-xs text-slate-400 mt-1">{t('obgyn.fertility.summary.status', 'الحالة')}</div>
            </CardContent>
          </Card>
        </div>

        {/* Couple Info & Lab Results */}
        <Card className="bg-transparent border border-slate-700 text-slate-100">
          <CardHeader><CardTitle className="text-white">{t('obgyn.fertility.diagnosticData', 'البيانات التشخيصية')}</CardTitle></CardHeader>
          <CardContent>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4 text-sm">
              <div><span className="text-slate-400">{t('obgyn.fertility.wife', 'الزوجة:')}</span> <span className="text-white font-bold">{fertCase.femalePatient?.fullName || '—'}</span></div>
              <div><span className="text-slate-400">{t('obgyn.fertility.husband', 'الزوج:')}</span> <span className="text-white font-bold">{fertCase.malePatient?.fullName || t('obgyn.fertility.notLinked', 'غير مربوط')}</span></div>
              <div><span className="text-slate-400">AMH:</span> <span className="text-white font-bold">{fertCase.amhLevel || '—'}{t('obgyn.fertility.unit.ngml', ' ng/mL')}</span></div>
              <div><span className="text-slate-400">FSH:</span> <span className="text-white font-bold">{fertCase.fshLevel || '—'}{t('obgyn.fertility.unit.miuml', ' mIU/mL')}</span></div>
              <div className="col-span-2"><span className="text-slate-400">{t('obgyn.fertility.diagnosisLabel', 'التشخيص:')}</span> <span className="text-white">{fertCase.diagnosis || '—'}</span></div>
              <div><span className="text-slate-400">{t('obgyn.fertility.semenAnalyses', 'تحاليل سائل منوي:')}</span> <span className="text-cyan-400 font-bold">{fertCase.semenAnalyses?.length || 0}</span></div>
              <div><span className="text-slate-400">{t('obgyn.fertility.andrologyVisits', 'زيارات ذكورة:')}</span> <span className="text-cyan-400 font-bold">{fertCase.andrologyVisits?.length || 0}</span></div>
            </div>
          </CardContent>
        </Card>

        {/* Cycles */}
        <Card className="bg-transparent border border-slate-700 text-slate-100">
          <CardHeader className="flex flex-row items-center justify-between">
            <CardTitle className="text-white">{t('obgyn.fertility.cycles', 'الدورات العلاجية')}</CardTitle>
            {fertCase.status === 'ACTIVE' && (
              <Button onClick={() => setShowNewCycleForm(!showNewCycleForm)} className="bg-violet-600 hover:bg-violet-500 text-white">
                {showNewCycleForm ? t('common.cancel', 'إلغاء') : t('obgyn.fertility.btn.newCycle', '+ دورة جديدة')}
              </Button>
            )}
          </CardHeader>
          <CardContent className="space-y-4">
            {showNewCycleForm && (
              <div className="bg-slate-900/60 p-4 rounded-lg border border-violet-500/30 space-y-3">
                <div className="grid grid-cols-3 gap-3">
                  <div className="space-y-1">
                    <Label className="text-slate-400">{t('obgyn.fertility.cycle.type', 'نوع الدورة')}</Label>
                    <ConsentChoice purpose="IVF" patientId={fertCase.femalePatientId??fertCase.femalePatient?.id} value={cycleConsent} onChange={setCycleConsent}/>
<Select value={cycleType} onValueChange={setCycleType}>
                      <SelectTrigger className="bg-slate-950 border-slate-700 text-white"><SelectValue /></SelectTrigger>
                      <SelectContent className="bg-slate-900 border-slate-700 text-white">
                        {Object.entries(cycleTypeLabels).map(([key, label]) => (
                          <SelectItem key={key} value={key} className="focus:bg-slate-800 focus:text-white">{label}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1">
                    <Label className="text-slate-400">{t('obgyn.fertility.cycle.protocol', 'البروتوكول')}</Label>
                    <Select value={protocol || 'none'} onValueChange={v => setProtocol(v === 'none' ? '' : v)}>
                      <SelectTrigger className="bg-slate-950 border-slate-700 text-white"><SelectValue /></SelectTrigger>
                      <SelectContent className="bg-slate-900 border-slate-700 text-white">
                        <SelectItem value="none" className="focus:bg-slate-800 focus:text-white">—</SelectItem>
                        <SelectItem value="Long" className="focus:bg-slate-800 focus:text-white">{t('obgyn.fertility.protocols.long', 'Long Protocol')}</SelectItem>
                        <SelectItem value="Short" className="focus:bg-slate-800 focus:text-white">{t('obgyn.fertility.protocols.short', 'Short Protocol')}</SelectItem>
                        <SelectItem value="Antagonist" className="focus:bg-slate-800 focus:text-white">{t('obgyn.fertility.protocols.antagonist', 'Antagonist')}</SelectItem>
                        <SelectItem value="Natural" className="focus:bg-slate-800 focus:text-white">{t('obgyn.fertility.protocols.natural', 'Natural')}</SelectItem>
                        <SelectItem value="Mini-stim" className="focus:bg-slate-800 focus:text-white">{t('obgyn.fertility.protocols.ministim', 'Mini-stim')}</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1">
                    <Label className="text-slate-400">{t('obgyn.fertility.cycle.startDate', 'تاريخ البدء')}</Label>
                    <Input type="date" value={startDate} onChange={e => setStartDate(e.target.value)} className="bg-slate-950 border-slate-700 text-white" />
                  </div>
                </div>
                <Button onClick={handleCreateCycle} className="bg-violet-600 hover:bg-violet-500 text-white w-full">{t('obgyn.fertility.btn.startCycle', 'بدء الدورة')}</Button>
              </div>
            )}

            {fertCase.cycles && fertCase.cycles.length > 0 ? (
              <div className="space-y-3">
                {fertCase.cycles.map(cycle => (
                  <div 
                    key={cycle.id}
                    className={`p-4 rounded-lg border cursor-pointer transition-all ${
                      selectedCycle?.id === cycle.id ? 'border-violet-500 bg-violet-950/20' : 'border-slate-700 hover:border-violet-500/40'
                    }`}
                    onClick={() => setSelectedCycle(selectedCycle?.id === cycle.id ? null : cycle)}
                  >
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-3">
                        <span className="bg-violet-600 text-white text-xs px-2 py-1 rounded-full font-bold">#{cycle.cycleNumber}</span>
                        <span className="text-white font-bold">{cycleTypeLabels[cycle.cycleType] || cycle.cycleType}</span>
                        {cycle.protocol && <span className="text-slate-400 text-xs">({cycle.protocol})</span>}
                        {cycle.ohssRiskLevel === 'HIGH' && (
                          <span className="px-2 py-0.5 rounded bg-rose-500/20 border border-rose-500/40 text-rose-300 text-[10px] font-bold">
                            OHSS مرتفع
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-2">
                        <Button
                          type="button"
                          size="sm"
                          onClick={(e) => {
                            e.stopPropagation();
                            setWorkspaceCycle(cycle);
                          }}
                          className="h-7 px-2.5 bg-violet-700 hover:bg-violet-600 text-white text-[11px]"
                        >
                          <Settings2 className="w-3 h-3 ml-1" /> إدارة الدورة ومختبر الأجنة
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          onClick={(e) => {
                            e.stopPropagation();
                            setPrintCycle(cycle);
                          }}
                          className="h-7 px-2.5 bg-slate-800 hover:bg-slate-700 text-sky-300 text-[11px]"
                        >
                          <Printer className="w-3 h-3 ml-1" /> طباعة التقرير
                        </Button>
                        <div className={`px-3 py-1 rounded-full text-xs font-bold border ${resultColors[cycle.pregnancyResult]}`}>
                          {resultLabels[cycle.pregnancyResult]}
                        </div>
                      </div>
                    </div>
                    
                    <div className="flex gap-4 mt-2 text-xs text-slate-400">
                      <span>{t('obgyn.fertility.cycle.started', 'بدأت: ')}{new Date(cycle.startDate).toLocaleDateString(i18n.language)}</span>
                      {cycle.eggsRetrieved != null && <span>{t('obgyn.fertility.cycle.eggs', 'بويضات: ')}<b className="text-sky-400">{cycle.eggsRetrieved}</b></span>}
                      {(cycle.eggsFertilized2PN ?? cycle.eggsFertilized) != null && <span>{t('obgyn.fertility.cycle.fertilized', 'مخصبة: ')}<b className="text-green-400">{cycle.eggsFertilized2PN ?? cycle.eggsFertilized}</b></span>}
                      {cycle.embryosTransferred != null && <span>{t('obgyn.fertility.cycle.transferred', 'مرجعة: ')}<b className="text-pink-400">{cycle.embryosTransferred}</b></span>}
                      {cycle.embryosFrozen != null && <span>{t('obgyn.fertility.cycle.frozen', 'مجمدة: ')}<b className="text-cyan-400">{cycle.embryosFrozen}</b> ❄️</span>}
                    </div>

                    {/* Expanded Cycle Details */}
                    {selectedCycle?.id === cycle.id && (
                      <div className="mt-4 space-y-3 border-t border-slate-700 pt-3">
                        <div className="grid grid-cols-3 md:grid-cols-6 gap-3 text-center">
                          {[
                            { label: t('obgyn.fertility.cycle.stimulationDays', 'أيام التحفيز'), value: cycle.stimulationDays },
                            { label: t('obgyn.fertility.cycle.matureEggs', 'بويضات ناضجة'), value: cycle.eggsMatureMII ?? cycle.eggsMature },
                            { label: t('obgyn.fertility.cycle.embryosDay3', 'أجنة يوم 3'), value: cycle.embryosDay3 },
                            { label: t('obgyn.fertility.cycle.embryosDay5', 'أجنة يوم 5'), value: cycle.embryosDay5 },
                            { label: t('obgyn.fertility.cycle.endometrialThickness', 'سماكة البطانة'), value: cycle.endometrialThickness ? `${cycle.endometrialThickness}${t('obgyn.fertility.unit.mm', ' مم')}` : null },
                            { label: t('obgyn.fertility.cycle.betaHcg', 'Beta HCG'), value: cycle.betaHCGResult },
                          ].map((item, idx) => (
                            <div key={idx} className="bg-slate-900/50 p-2 rounded-lg">
                              <div className="text-white font-bold">{item.value ?? '—'}</div>
                              <div className="text-[10px] text-slate-500">{item.label}</div>
                            </div>
                          ))}
                        </div>

                        {/* Embryos */}
                        {cycle.embryos && cycle.embryos.length > 0 && (
                          <div>
                            <h5 className="text-xs text-slate-400 font-bold mb-1">{t('obgyn.fertility.cycle.embryos', 'الأجنة:')}</h5>
                            <div className="flex gap-2 flex-wrap">
                              {cycle.embryos.map((e: any) => (
                                <span key={e.id} className={`px-2 py-1 rounded text-xs border ${
                                  e.status === 'FROZEN' ? 'border-cyan-500/40 bg-cyan-900/20 text-cyan-400' :
                                  e.status === 'TRANSFERRED' ? 'border-pink-500/40 bg-pink-900/20 text-pink-400' :
                                  'border-slate-600 bg-slate-800 text-slate-300'
                                }`}>
                                  #{e.embryoNumber} — D{e.day} {e.gardnerGrade || e.grade || ''} {e.pgtResult && e.pgtResult !== 'PENDING' ? `[PGT:${e.pgtResult}]` : ''} ({embryoStatusLabels[e.status] || e.status})
                                </span>
                              ))}
                            </div>
                          </div>
                        )}

                        {/* Medications */}
                        {cycle.medications && cycle.medications.length > 0 && (
                          <div>
                            <h5 className="text-xs text-slate-400 font-bold mb-1">{t('obgyn.fertility.cycle.medications', 'الأدوية:')}</h5>
                            <div className="flex gap-2 flex-wrap">
                              {cycle.medications.map((m: any) => (
                                <span key={m.id} className="px-2 py-1 rounded text-xs border border-amber-500/30 bg-amber-900/10 text-amber-300">
                                  💊 {m.medicationName} — {m.dose} {m.route ? `(${m.route})` : ''}
                                </span>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-center text-slate-500 py-6">{t('obgyn.fertility.cycle.emptyState', 'لا توجد دورات علاجية مسجلة بعد.')}</p>
            )}
          </CardContent>
        </Card>
        {workspaceCycle && (
          <IvfCycleWorkspaceModal
            cycle={workspaceCycle}
            onUpdated={async () => {
              await loadCase(fertCase.id);
              setWorkspaceCycle(null);
            }}
            onClose={() => setWorkspaceCycle(null)}
          />
        )}
        {printCycle && (
          <IvfCyclePrintModal
            cycle={printCycle}
            hospitalName={
              fertCase.hospital?.displayNameAr ||
              fertCase.hospital?.nameAr ||
              fertCase.hospital?.nameEn ||
              'المؤسسة الطبية'
            }
            femaleName={fertCase.femalePatient?.fullName}
            femaleMrn={fertCase.femalePatient?.mrn}
            maleName={fertCase.malePatient?.fullName}
            maleMrn={fertCase.malePatient?.mrn}
            onClose={() => setPrintCycle(null)}
          />
        )}
      </div>
    );
  }

  // === Cases List View ===
  return (
    <div className="container mx-auto p-6 space-y-6" dir={isRtl ? "rtl" : "ltr"}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold text-white flex items-center gap-2.5">
          <Dna className="w-6 h-6 text-violet-400" strokeWidth={1.75} />
          <span>{t('obgyn.fertility.list.title', 'الحقن المجهري وعلاج العقم')}</span>
        </h1>
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            onClick={() => setActiveTab('CASES')}
            className={activeTab === 'CASES' ? 'bg-violet-600 text-white text-xs' : 'bg-slate-800 text-slate-300 text-xs'}
          >
            <Dna className="w-3.5 h-3.5 ml-1" /> ملفات العقم والحقن المجهري
          </Button>
          <Button
            type="button"
            onClick={() => setActiveTab('CRYO')}
            className={activeTab === 'CRYO' ? 'bg-cyan-600 text-white text-xs' : 'bg-slate-800 text-slate-300 text-xs'}
          >
            <Snowflake className="w-3.5 h-3.5 ml-1" /> بنك التجميد بنظام الشاهدين (CryoBank)
          </Button>
          {activeTab === 'CASES' && (
            <Button onClick={() => setShowNewCaseForm(!showNewCaseForm)} className="bg-violet-600 hover:bg-violet-500 text-white text-xs">
              {showNewCaseForm ? t('common.cancel', 'إلغاء') : t('obgyn.fertility.btn.openNewCase', '+ فتح ملف جديد')}
            </Button>
          )}
          <Button variant="secondary" onClick={() => navigate(patientId ? `/obgyn/fertility?patientId=${patientId}` : '/obgyn/fertility', { replace: true })} className="bg-slate-800 text-slate-200 hover:bg-slate-700 text-xs">{t('obgyn.fertility.btn.back', 'رجوع')}</Button>
        </div>
      </div>

      {activeTab === 'CRYO' ? (
        <CryoBankPanel />
      ) : (
      <>
      {labKpis && labKpis.totalCycles > 0 && (
        <div className="grid grid-cols-2 md:grid-cols-6 gap-3 text-center">
          <div className="rounded-xl border border-slate-700 bg-slate-900/50 p-3">
            <div className="text-lg font-bold text-white">{labKpis.totalCycles}</div>
            <div className="text-[10px] text-slate-400">إجمالي الدورات</div>
          </div>
          <div className="rounded-xl border border-sky-500/30 bg-sky-950/20 p-3">
            <div className="text-lg font-bold text-sky-400">{labKpis.avgMaturationRatePct != null ? `${labKpis.avgMaturationRatePct}%` : '—'}</div>
            <div className="text-[10px] text-slate-400">النضج (ESHRE ≥75%)</div>
          </div>
          <div className="rounded-xl border border-emerald-500/30 bg-emerald-950/20 p-3">
            <div className="text-lg font-bold text-emerald-400">{labKpis.avgFertilizationRatePct != null ? `${labKpis.avgFertilizationRatePct}%` : '—'}</div>
            <div className="text-[10px] text-slate-400">الإخصاب (ESHRE ≥65%)</div>
          </div>
          <div className="rounded-xl border border-violet-500/30 bg-violet-950/20 p-3">
            <div className="text-lg font-bold text-violet-400">{labKpis.avgBlastulationRatePct != null ? `${labKpis.avgBlastulationRatePct}%` : '—'}</div>
            <div className="text-[10px] text-slate-400">التكيّس (ESHRE ≥40%)</div>
          </div>
          <div className="rounded-xl border border-pink-500/30 bg-pink-950/20 p-3">
            <div className="text-lg font-bold text-pink-400">{labKpis.clinicalPregnancyRatePct != null ? `${labKpis.clinicalPregnancyRatePct}%` : '—'}</div>
            <div className="text-[10px] text-slate-400">الحمل السريري</div>
          </div>
          <div className="rounded-xl border border-rose-500/30 bg-rose-950/20 p-3">
            <div className="text-lg font-bold text-rose-400">{labKpis.highOhssCount}</div>
            <div className="text-[10px] text-slate-400">حالات OHSS مرتفع</div>
          </div>
        </div>
      )}

      {showNewCaseForm && (
        <Card className="bg-transparent border border-violet-500/30 text-slate-100">
          <CardHeader><CardTitle className="text-violet-400">{t('obgyn.fertility.create.title', 'فتح ملف عقم جديد')}</CardTitle></CardHeader>
          <CardContent className="space-y-4">
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
              {!patientId && (
                <div className="space-y-1 relative md:col-span-2">
                  <Label className="text-slate-400">{t('obgyn.fertility.create.wifeSearchLabel', 'ملف الزوجة (المريضة) * — ابحث بالاسم أو رقم الملف')}</Label>
                  {femalePatientInfo ? (
                    <div className="flex items-center gap-2 bg-slate-900 border border-violet-500/30 rounded-lg px-3 py-2">
                      <span className="text-white font-bold text-sm flex-1">{femalePatientInfo.fullName}</span>
                      <span className="text-xs text-slate-400 font-mono">MRN: {femalePatientInfo.mrn}</span>
                      <button type="button" onClick={clearFemalePatient} className="text-red-400 hover:text-red-300 text-xs bg-slate-800 px-2 py-1 rounded">{t('obgyn.fertility.btn.remove', '✕ إزالة')}</button>
                    </div>
                  ) : (
                    <Input
                      value={femaleSearch}
                      onChange={e => searchFemalePatient(e.target.value)}
                      placeholder={t('obgyn.fertility.create.wifeSearchPlaceholder', 'ابحث عن الزوجة بالاسم أو رقم الملف أو الهاتف...')}
                      className="bg-slate-900 border-slate-700 text-white"
                      autoComplete="off"
                    />
                  )}
                  {showFemaleResults && femaleSearchResults.length > 0 && (
                    <div className="absolute top-full left-0 right-0 mt-1 bg-slate-900 border border-slate-600 rounded-xl shadow-2xl z-40 max-h-48 overflow-y-auto">
                      {femaleSearchResults.map((p) => (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => selectFemalePatient(p)}
                          className="w-full text-right px-3 py-2.5 hover:bg-violet-900/20 border-b border-slate-800/50 last:border-0 flex items-center justify-between gap-2 transition-colors text-sm"
                        >
                          <span className="text-white font-bold truncate">{p.fullName}</span>
                          <span className="text-[11px] text-slate-400 font-mono">{p.mrn}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
              <div className="space-y-1 relative md:col-span-2">
                <Label className="text-slate-400">{t('obgyn.fertility.create.husbandSearchLabel', 'ملف الزوج (اختياري) — ابحث بالاسم أو رقم الملف')}</Label>
                {malePatientInfo ? (
                  <div className="flex items-center gap-2 bg-slate-900 border border-emerald-500/30 rounded-lg px-3 py-2">
                    <span className="text-emerald-400">👨</span>
                    <span className="text-white font-bold text-sm flex-1">{malePatientInfo.fullName}</span>
                    <span className="text-xs text-slate-400 font-mono">MRN: {malePatientInfo.mrn}</span>
                    <button type="button" onClick={clearMalePatient} className="text-red-400 hover:text-red-300 text-xs bg-slate-800 px-2 py-1 rounded">{t('obgyn.fertility.btn.remove', '✕ إزالة')}</button>
                  </div>
                ) : (
                  <Input
                    value={maleSearch}
                    onChange={e => searchMalePatient(e.target.value)}
                    placeholder={t('obgyn.fertility.create.husbandSearchPlaceholder', 'ابحث عن الزوج بالاسم أو رقم الملف أو الهاتف...')}
                    className="bg-slate-900 border-slate-700 text-white"
                    autoComplete="off"
                  />
                )}
                {showMaleResults && maleSearchResults.length > 0 && (
                  <div className="absolute top-full left-0 right-0 mt-1 bg-slate-900 border border-slate-600 rounded-xl shadow-2xl z-40 max-h-48 overflow-y-auto">
                    {maleSearchResults.map((p: any) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => selectMalePatient(p)}
                        className="w-full text-right px-3 py-2.5 hover:bg-violet-900/20 border-b border-slate-800/50 last:border-0 flex items-center gap-2 transition-colors text-sm"
                      >
                        <span className="text-lg">👨</span>
                        <div className="flex-1 min-w-0">
                          <div className="text-white font-bold truncate">{p.fullName}</div>
                          <div className="text-[10px] text-slate-400">MRN: <span className="text-violet-400 font-mono">{p.mrn}</span>{p.phone && <span className="mr-2">📞 {p.phone}</span>}</div>
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <div className="space-y-1">
                <Label className="text-slate-400">{t('obgyn.fertility.create.infertilityType', 'نوع العقم')}</Label>
                <Select value={infertilityType} onValueChange={setInfertilityType}>
                  <SelectTrigger className="bg-slate-900 border-slate-700 text-white"><SelectValue /></SelectTrigger>
                  <SelectContent className="bg-slate-900 border-slate-700 text-white">
                    {Object.entries(infertilityLabels).map(([key, label]) => (
                      <SelectItem key={key} value={key} className="focus:bg-slate-800 focus:text-white">{label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label className="text-slate-400">{t('obgyn.fertility.create.duration', 'مدة عدم الإنجاب (سنوات)')}</Label>
                <Input type="number" value={durationYears} onChange={e => setDurationYears(e.target.value ? Number(e.target.value) : '')} className="bg-slate-900 border-slate-700 text-white" />
              </div>
              <div className="space-y-1">
                <Label className="text-slate-400">{t('obgyn.fertility.create.amh', 'AMH (ng/mL)')}</Label>
                <Input type="number" step="0.01" value={amhLevel} onChange={e => setAmhLevel(e.target.value ? Number(e.target.value) : '')} className="bg-slate-900 border-slate-700 text-white" />
              </div>
              <div className="space-y-1">
                <Label className="text-slate-400">{t('obgyn.fertility.create.fsh', 'FSH (mIU/mL)')}</Label>
                <Input type="number" step="0.01" value={fshLevel} onChange={e => setFshLevel(e.target.value ? Number(e.target.value) : '')} className="bg-slate-900 border-slate-700 text-white" />
              </div>
            </div>
            <div className="space-y-1">
              <Label className="text-slate-400">{t('obgyn.fertility.create.diagnosis', 'التشخيص')}</Label>
              <Input value={diagnosis} onChange={e => setDiagnosis(e.target.value)} placeholder={t('obgyn.fertility.create.diagnosisPlaceholder', 'التشخيص التفصيلي...')} className="bg-slate-900 border-slate-700 text-white" />
            </div>
            <Button onClick={handleCreateCase} className="bg-violet-600 hover:bg-violet-500 text-white w-full font-bold">{t('obgyn.fertility.btn.submitCase', 'فتح الملف')}</Button>
          </CardContent>
        </Card>
      )}

      {cases.length > 0 ? (
        <div className="space-y-3">
          {cases.map(c => (
            <Card key={c.id} className={`bg-transparent border cursor-pointer hover:border-violet-500/50 transition-colors ${c.status === 'ACTIVE' ? 'border-violet-500/30' : 'border-slate-700'}`} onClick={() => navigate(`/obgyn/fertility?caseId=${c.id}`)}>
              <CardContent className="p-4 flex items-center justify-between">
                <div className="flex items-center gap-4">
                  <span className="text-2xl">🧬</span>
                  <div>
                    <div className="text-white font-bold">👩 {c.femalePatient?.fullName || `${t('obgyn.fertility.list.caseNumber', 'ملف #')}${c.id}`} {c.malePatient && <span className="text-slate-400 font-normal">{t('obgyn.fertility.maleIcon', ' — 👨 ')}{c.malePatient.fullName}</span>}</div>
                    <div className="text-xs text-slate-400">
                      {infertilityLabels[c.infertilityType]} — {c.durationYears ? `${c.durationYears}${t('obgyn.fertility.unit.years', ' سنة')}` : ''}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-3">
                  <span className="text-xs text-slate-400">{c._count?.cycles || 0}{t('obgyn.fertility.list.cyclesCount', ' دورات')}</span>
                  <span className={`px-3 py-1 rounded-full text-xs font-bold border ${c.status === 'ACTIVE' ? 'text-violet-400 bg-violet-900/20 border-violet-500/30' : 'text-slate-500 bg-slate-800 border-slate-700'}`}>
                    {statusLabels[c.status]}
                  </span>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      ) : !showNewCaseForm ? (
        <div className="text-center py-12 text-slate-500">
          <p className="text-lg mb-2">{patientId ? t('obgyn.fertility.list.noCases', 'لا توجد ملفات عقم لهذه المريضة.') : t('obgyn.fertility.list.noActiveCases', 'لا توجد حالات نشطة.')}</p>
          <Button onClick={() => setShowNewCaseForm(true)} className="bg-violet-600 hover:bg-violet-500 text-white">{t('obgyn.fertility.btn.openNewCaseSimple', 'فتح ملف عقم جديد')}</Button>
        </div>
      ) : null}
      </>
      )}
    </div>
  );
}
