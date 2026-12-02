import { useTranslation } from "react-i18next";
/**
 * Patient Portal — Medical Records Page
 * 
 * Tabbed view of: Vitals, Lab Results, Medications, Allergies, Diagnoses, Encounters
 */

import { useEffect, useState } from 'react';
import { portalApi } from '../../api/portalApi';
import { usePortalAuthStore } from '../../stores/portalAuthStore';
import { FileText, Activity, FlaskConical, Pill, AlertTriangle, Stethoscope, Loader2, Download } from 'lucide-react';
import { toast } from 'sonner';

function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

type Tab = 'vitals' | 'labs' | 'medications' | 'allergies' | 'diagnoses' | 'encounters';

 
const tabs: { key: Tab; label: string; icon: any }[] = [
  { key: 'vitals', label: 'العلامات الحيوية', icon: Activity },
  { key: 'labs', label: 'نتائج التحاليل', icon: FlaskConical },
  { key: 'medications', label: 'الأدوية', icon: Pill },
  { key: 'allergies', label: 'الحساسية', icon: AlertTriangle },
  { key: 'diagnoses', label: 'التشخيصات', icon: Stethoscope },
  { key: 'encounters', label: 'الزيارات', icon: FileText },
];

export default function PortalMedicalRecords() {
  const { i18n } = useTranslation();
  const isRtl = i18n.language === "ar";
  const patient = usePortalAuthStore((state) => state.patient);

  const [activeTab, setActiveTab] = useState<Tab>('vitals');
   
  const [data, setData] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [hospitalName, setHospitalName] = useState<string>(
    patient?.hospitalName || '',
  );

  const endpoints: Record<Tab, string> = {
    vitals: '/medical/vitals',
    labs: '/medical/lab-results',
    medications: '/medical/medications',
    allergies: '/medical/allergies',
    diagnoses: '/medical/diagnoses',
    encounters: '/medical/encounters',
  };

  useEffect(() => {
    let active = true;
    portalApi
      .get('/auth/me')
      .then((res) => {
        if (!active) return;
        const h = res.data?.hospital;
        const resolved = isRtl
          ? h?.displayNameAr || h?.nameAr || h?.displayName || h?.name
          : h?.displayName || h?.name || h?.displayNameAr || h?.nameAr;
        if (typeof resolved === 'string' && resolved.trim()) {
          setHospitalName(resolved.trim());
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [isRtl]);

  useEffect(() => {
     
    setLoading(true);
    portalApi.get(endpoints[activeTab])
      .then(res => setData(res.data?.items || res.data || []))
      .catch(() => {})
      .finally(() => setLoading(false));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab]);

   
  const handleDownloadPdf = (item: any) => {
    // Simulated PDF Download using print window
    const printWindow = window.open('', '_blank');
    if (!printWindow) {
      toast.error('يرجى السماح بالنوافذ المنبثقة (Pop-ups)');
      return;
    }

    const facilityTitle =
      hospitalName.trim() ||
      patient?.hospitalName?.trim() ||
      (isRtl ? 'المؤسسة الصحية' : 'Medical Facility');
    const safeFacilityTitle = escapeHtml(facilityTitle);
    const safeTestName = escapeHtml(item.test?.name || 'تحليل');
    const safeTestLabel = escapeHtml(item.test?.name || 'غير محدد');
    const safeDate = escapeHtml(
      item.createdAt ? new Date(item.createdAt).toLocaleDateString('ar-LY') : '',
    );
    const safeStatus = escapeHtml(
      item.resultStatus === 'FINAL' ? 'نهائية' : 'مبدئية',
    );
    const safeResult = escapeHtml(
      item.resultValue || 'تم إرفاق النتيجة في النظام.',
    );
    const safeRefRange = item.referenceRange
      ? escapeHtml(item.referenceRange)
      : '';
    const safeNotes = item.notes ? escapeHtml(item.notes) : '';
    
    printWindow.document.write(`
      <html dir="${isRtl ? 'rtl' : 'ltr'}" lang="${isRtl ? 'ar' : 'en'}">
        <head>
          <title>نتيجة تحليل - ${safeTestName}</title>
          <style>
            body { font-family: 'Tajawal', system-ui, sans-serif; padding: 40px; color: #333; }
            .header { text-align: center; border-bottom: 2px solid #2B5E7D; padding-bottom: 20px; margin-bottom: 30px; }
            .header h1 { color: #2B5E7D; margin: 0; }
            .info-table { width: 100%; margin-bottom: 30px; border-collapse: collapse; }
            .info-table td { padding: 10px; border: 1px solid #ddd; }
            .info-table td.label { font-weight: bold; background-color: #f9fafb; width: 30%; }
            .result-box { padding: 20px; border: 1px solid #2B5E7D; border-radius: 8px; background-color: #f0f7fb; }
            .footer { margin-top: 50px; text-align: center; font-size: 12px; color: #666; }
          </style>
        </head>
        <body>
          <div class="header">
            <h1>${safeFacilityTitle}</h1>
            <h2>تقرير نتيجة تحليل طبي</h2>
          </div>
          <table class="info-table">
            <tr><td class="label">اسم التحليل</td><td>${safeTestLabel}</td></tr>
            <tr><td class="label">تاريخ النتيجة</td><td>${safeDate}</td></tr>
            <tr><td class="label">حالة النتيجة</td><td>${safeStatus}</td></tr>
          </table>
          <div class="result-box">
            <h3 style="margin-top:0">النتيجة:</h3>
            <p>${safeResult}</p>
            ${safeRefRange ? `<p><small>المعدل الطبيعي: ${safeRefRange}</small></p>` : ''}
            ${safeNotes ? `<p><strong>ملاحظات:</strong> ${safeNotes}</p>` : ''}
          </div>
          <div class="footer">
            <p>هذا التقرير صادر إلكترونياً من بوابة المريض - ${safeFacilityTitle}</p>
          </div>
          <script>
            window.onload = function() { window.print(); window.close(); }
          </script>
        </body>
      </html>
    `);
    printWindow.document.close();
  };

  return (
    <div className="portal-page">
      <div className="portal-page-header">
        <h1><FileText size={28} /> السجلات الطبية</h1>
      </div>

      {/* Tabs */}
      <div className="portal-tabs">
        {tabs.map(tab => (
          <button
            key={tab.key}
            className={`portal-tab ${activeTab === tab.key ? 'active' : ''}`}
            onClick={() => setActiveTab(tab.key)}
          >
            <tab.icon size={16} />
            {tab.label}
          </button>
        ))}
      </div>

      {/* Content */}
      {loading ? (
        <div className="portal-page-loader"><Loader2 className="animate-spin" size={30} /></div>
      ) : data.length === 0 ? (
        <div className="portal-empty">
          <FileText size={48} />
          <p>لا توجد سجلات</p>
        </div>
      ) : (
        <div className="portal-list">
          { }
          {data.map((item: any, i: number) => (
            <div key={item.id || i} className="portal-list-item">
              <div className="portal-list-item-content">
                {activeTab === 'vitals' && (
                  <>
                    <div className="portal-list-item-top">
                      <span className="portal-list-date">{new Date(item.createdAt).toLocaleDateString('ar-LY')}</span>
                    </div>
                    <div className="portal-vitals-grid">
                      {item.temperature && <span>🌡 {item.temperature}°C</span>}
                      {item.heartRate && <span>❤️ {item.heartRate} bpm</span>}
                      {item.bpSystolic && <span>🩸 {item.bpSystolic}/{item.bpDiastolic}</span>}
                      {item.o2Saturation && <span>💨 {item.o2Saturation}%</span>}
                    </div>
                  </>
                )}
                {activeTab === 'labs' && (
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', width: '100%' }}>
                    <div>
                      <h4>{item.test?.name || 'تحليل'}</h4>
                      <p className="portal-card-sub">{item.resultStatus === 'FINAL' ? 'نتيجة نهائية' : 'مبدئية'}</p>
                    </div>
                    {item.resultStatus === 'FINAL' && (
                      <button 
                        className="portal-secondary-btn" 
                        style={{ padding: '0.4rem 0.8rem', fontSize: '0.9rem' }}
                        onClick={() => handleDownloadPdf(item)}
                      >
                        <Download size={16} /> تحميل PDF
                      </button>
                    )}
                  </div>
                )}
                {activeTab === 'medications' && (
                  <>
                    { }
                    <h4>{item.items?.map((i: any) => i.product?.name).join(', ') || 'وصفة'}</h4>
                    <p className="portal-card-sub">
                      د. {item.doctor?.fullName} — {new Date(item.createdAt).toLocaleDateString('ar-LY')}
                    </p>
                    <span className={`portal-status ${item.status === 'ACTIVE' ? 'status-active' : 'status-completed'}`}>
                      {item.status === 'ACTIVE' ? 'نشطة' : 'منتهية'}
                    </span>
                  </>
                )}
                {activeTab === 'allergies' && (
                  <>
                    <h4>{item.allergen}</h4>
                    <span className={`portal-tag ${item.severity === 'HIGH' ? 'danger' : 'warning'}`}>
                      {item.severity === 'HIGH' ? 'شديدة' : item.severity === 'MODERATE' ? 'متوسطة' : 'خفيفة'}
                    </span>
                    {item.reaction && <p className="portal-card-sub">{item.reaction}</p>}
                  </>
                )}
                {activeTab === 'diagnoses' && (
                  <>
                    <h4>{item.description || item.code || 'تشخيص'}</h4>
                    <p className="portal-card-sub">{new Date(item.createdAt).toLocaleDateString('ar-LY')}</p>
                  </>
                )}
                {activeTab === 'encounters' && (
                  <>
                    <div className="portal-list-item-top">
                      <span className={`portal-status ${item.status === 'OPEN' ? 'status-active' : 'status-completed'}`}>
                        {item.status === 'OPEN' ? 'مفتوحة' : item.status === 'COMPLETED' ? 'مكتملة' : item.status}
                      </span>
                      <span className="portal-list-date">{new Date(item.createdAt).toLocaleDateString('ar-LY')}</span>
                    </div>
                    <div className="portal-list-item-details">
                      {item.doctor && <span>د. {item.doctor.fullName}</span>}
                      {item.department && <span>{item.department.name}</span>}
                    </div>
                    {item.chiefComplaint && <p className="portal-list-item-note">{item.chiefComplaint}</p>}
                  </>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
