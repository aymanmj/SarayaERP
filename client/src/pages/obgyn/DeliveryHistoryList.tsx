import { useState, useEffect } from 'react';
import { apiClient } from '../../api/apiClient';
import { useTranslation } from 'react-i18next';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Badge } from '@/components/ui/badge';
import { format } from 'date-fns';
import { HeartPulse, Printer, ShieldCheck, Tag } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { toast } from 'sonner';
import { BirthNoticePrintModal, type BirthNoticeData } from './components/BirthNoticePrintModal';
import { PostnatalCarePanel } from './components/PostnatalCarePanel';
import { ThermalLabelModal } from '@/components/print/ThermalLabelModal';

interface Baby {
    id: number;
    gender: 'MALE' | 'FEMALE';
    weight: number;
    birthTime: string;
    apgarScore1?: number;
    apgarScore5?: number;
    status?: string;
    nicuEncounterId?: number | null;
    generatedPatient?: { id: number; mrn: string; fullName: string } | null;
    notes?: string;
}

interface Delivery extends BirthNoticeData {
    id: number;
    encounterId: number;
    deliveryMethod: string;
    inductionMethod: string;
    placentaDelivery: string;
    episiotomy: boolean;
    perinealTear: string;
    bloodLoss?: number;
    babyCount: number;
    notes?: string;
    babies: Baby[];
    encounter: {
        admissionDate: string;
        hospitalId: number;
        hospital?: BirthNoticeData['encounter'] extends { hospital?: infer H } ? H : never;
        patient?: BirthNoticeData['encounter'] extends { patient?: infer P } ? P : never;
        admission?: {
            actualAdmissionDate: string;
        };
    };
}

interface Props {
    patientId: number;
}

export function DeliveryHistoryList({ patientId }: Props) {
    const { t, i18n } = useTranslation();
    const isRtl = i18n.language === 'ar';
    const [deliveries, setDeliveries] = useState<Delivery[]>([]);
    const [loading, setLoading] = useState(false);
    const [selectedNotice, setSelectedNotice] = useState<Delivery | null>(null);
    const [selectedPnc, setSelectedPnc] = useState<Delivery | null>(null);
    const [wristbandPatientId, setWristbandPatientId] = useState<number | null>(null);

    const handleSignSafety = async (deliveryId: number) => {
        try {
            const res = await apiClient.post(`/obgyn/deliveries/${deliveryId}/safety-sign`, {
                notes: 'توقيع السلامة من سجل الولادات',
            });
            if (res.data?.incident?.incidentNumber) {
                toast.warning(`تم فتح بلاغ سلامة تلقائيًا: ${res.data.incident.incidentNumber}`);
            } else {
                toast.success('تم توقيع سلامة الولادة إلكترونيًا');
            }
            await loadDeliveries();
        } catch {
            toast.error('تعذر توقيع سلامة الولادة');
        }
    };

    useEffect(() => {
        if (patientId) {
            loadDeliveries();
        }
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [patientId]);

    const loadDeliveries = async () => {
        setLoading(true);
        try {
            const res = await apiClient.get<Delivery[]>(`/obgyn/deliveries/patient/${patientId}`);
            setDeliveries(res.data);
        } catch (err) {
            console.error('Failed to load delivery history', err);
        } finally {
            setLoading(false);
        }
    };

    if (loading) return <div className="text-center p-4 text-slate-400">{t('obgyn.deliveryList.loading')}</div>;

    if (deliveries.length === 0) {
        return (
            <div className="text-center p-4 mt-4 border border-slate-800 rounded-lg bg-slate-900/30">
                <p className="text-slate-500 text-sm">
                    {t('obgyn.deliveryList.emptyState')}
                    <br/>
                    {t('obgyn.deliveryList.emptyNote')}
                </p>
            </div>
        );
    }

    return (
        <Card className="bg-transparent border border-slate-700 text-slate-100 mt-6" dir={isRtl ? "rtl" : "ltr"}>
            <CardHeader>
                <CardTitle className="text-lg font-bold text-white mb-2">{t('obgyn.deliveryList.title')}</CardTitle>
            </CardHeader>
            <CardContent>
                <div className="rounded-md border border-slate-800 bg-slate-900/50">
                    <Table>
                        <TableHeader className="bg-slate-900">
                            <TableRow className="border-slate-800 hover:bg-slate-900">
                                <TableHead className={`text-slate-400 ${isRtl ? 'text-right' : 'text-left'}`}>{t('obgyn.deliveryList.table.date')}</TableHead>
                                <TableHead className={`text-slate-400 ${isRtl ? 'text-right' : 'text-left'}`}>{t('obgyn.deliveryList.table.method')}</TableHead>
                                <TableHead className="text-slate-400 text-center">{t('obgyn.deliveryList.table.babyCount')}</TableHead>
                                <TableHead className={`text-slate-400 ${isRtl ? 'text-right' : 'text-left'}`}>{t('obgyn.deliveryList.table.babyDetails')}</TableHead>
                                <TableHead className={`text-slate-400 ${isRtl ? 'text-right' : 'text-left'}`}>{t('obgyn.deliveryList.table.notes')}</TableHead>
                                <TableHead className="text-slate-400 text-center">إجراءات</TableHead>
                            </TableRow>
                        </TableHeader>
                        <TableBody>
                            {deliveries.map((delivery) => (
                                <TableRow key={delivery.id} className="border-slate-800 hover:bg-slate-800/50">
                                    <TableCell className="font-medium text-slate-200">
                                        {delivery.encounter.admission?.actualAdmissionDate 
                                            ? format(new Date(delivery.encounter.admission.actualAdmissionDate), 'yyyy-MM-dd') 
                                            : delivery.encounter.admissionDate 
                                                ? format(new Date(delivery.encounter.admissionDate), 'yyyy-MM-dd')
                                                : format(new Date(), 'yyyy-MM-dd')}
                                        <div className="text-xs text-slate-500">
                                            {delivery.encounter.admission?.actualAdmissionDate 
                                                ? format(new Date(delivery.encounter.admission.actualAdmissionDate), 'hh:mm a')
                                                : format(new Date(), 'hh:mm a')}
                                        </div>
                                    </TableCell>
                                    <TableCell>
                                        <Badge variant="outline" className={`
                                            ${delivery.deliveryMethod.includes('CS') ? 'border-rose-500 text-rose-400' : 'border-emerald-500 text-emerald-400'}
                                        `}>
                                            {delivery.deliveryMethod.replace('_', ' ')}
                                        </Badge>
                                        {delivery.inductionMethod !== 'NONE' && (
                                            <div className="text-xs text-slate-500 mt-1">
                                                Induction: {delivery.inductionMethod}
                                            </div>
                                        )}
                                    </TableCell>
                                    <TableCell className="text-center text-lg font-bold text-sky-400">
                                        {delivery.babyCount}
                                    </TableCell>
                                    <TableCell>
                                        <div className="space-y-1">
                                            {delivery.babies.map((baby) => (
                                                <div key={baby.id} className="text-sm flex items-center gap-2">
                                                    <span className={`w-2 h-2 rounded-full ${baby.gender === 'MALE' ? 'bg-blue-400' : 'bg-pink-400'}`}></span>
                                                    <span className="text-slate-300">
                                                        {baby.gender === 'MALE' ? t('obgyn.deliveryList.table.male') : t('obgyn.deliveryList.table.female')}
                                                    </span>
                                                    {baby.weight && <span className="text-slate-500">({baby.weight} kg)</span>}
                                                </div>
                                            ))}
                                        </div>
                                    </TableCell>
                                    <TableCell>
                                        <div className="text-sm space-y-1">
                                            {delivery.pphAlertTriggered && (
                                                <span className="inline-block px-1.5 py-0.5 rounded bg-rose-500/20 text-rose-300 text-[10px] font-bold">
                                                    إنذار PPH
                                                </span>
                                            )}
                                            {delivery.deliverySignedAt && (
                                                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 text-[10px] font-bold">
                                                    <ShieldCheck className="w-3 h-3" /> موقّع
                                                </span>
                                            )}
                                            {delivery.perinealTear !== 'NONE' && (
                                                <span className="block text-amber-400 text-xs">Tear: {delivery.perinealTear}</span>
                                            )}
                                            {delivery.bloodLoss && delivery.bloodLoss > 500 && (
                                                <span className="block text-rose-400 text-xs">Blood Loss: {delivery.bloodLoss}ml</span>
                                            )}
                                            {delivery.notes && (
                                                <span className="block text-slate-400 italic text-xs truncate max-w-[200px]" title={delivery.notes}>
                                                    {delivery.notes}
                                                </span>
                                            )}
                                            {!delivery.notes && delivery.perinealTear === 'NONE' && !delivery.bloodLoss && !delivery.pphAlertTriggered && (
                                                <span className="text-slate-600">-</span>
                                            )}
                                        </div>
                                    </TableCell>
                                    <TableCell>
                                        <div className="flex flex-wrap items-center justify-center gap-1">
                                            {!delivery.deliverySignedAt && (
                                                <Button
                                                    type="button"
                                                    size="sm"
                                                    onClick={() => handleSignSafety(delivery.id)}
                                                    className="h-7 px-2 bg-rose-700 hover:bg-rose-600 text-white text-[10px]"
                                                    title="توقيع السلامة وتأكيد PPH"
                                                >
                                                    <ShieldCheck className="w-3 h-3 ml-1" /> توقيع
                                                </Button>
                                            )}
                                            <Button
                                                type="button"
                                                size="sm"
                                                onClick={() => setSelectedNotice(delivery)}
                                                className="h-7 px-2 bg-sky-700 hover:bg-sky-600 text-white text-[10px]"
                                                title="طباعة إخطار الولادة"
                                            >
                                                <Printer className="w-3 h-3 ml-1" /> إخطار
                                            </Button>
                                            <Button
                                                type="button"
                                                size="sm"
                                                onClick={() => setSelectedPnc(delivery)}
                                                className="h-7 px-2 bg-pink-700 hover:bg-pink-600 text-white text-[10px]"
                                                title="متابعة النفاس (PNC)"
                                            >
                                                <HeartPulse className="w-3 h-3 ml-1" /> النفاس
                                            </Button>
                                            <Button
                                                type="button"
                                                size="sm"
                                                onClick={() => setWristbandPatientId(patientId)}
                                                className="h-7 px-2 bg-slate-800 hover:bg-slate-700 text-sky-300 text-[10px]"
                                                title="سوار الأم (ZPL)"
                                            >
                                                <Tag className="w-3 h-3 ml-1" /> سوار
                                            </Button>
                                        </div>
                                    </TableCell>
                                </TableRow>
                            ))}
                        </TableBody>
                    </Table>
                </div>
            </CardContent>
            {selectedNotice && (
                <BirthNoticePrintModal
                    delivery={selectedNotice}
                    onClose={() => setSelectedNotice(null)}
                />
            )}
            {selectedPnc && (
                <PostnatalCarePanel
                    deliveryId={selectedPnc.id}
                    motherName={selectedPnc.encounter?.patient?.fullName ?? undefined}
                    onClose={() => setSelectedPnc(null)}
                />
            )}
            {wristbandPatientId && (
                <ThermalLabelModal
                    kind="WRISTBAND"
                    entityId={wristbandPatientId}
                    onClose={() => setWristbandPatientId(null)}
                />
            )}
        </Card>
    );
}
