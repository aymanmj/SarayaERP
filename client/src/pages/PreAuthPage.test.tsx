/**
 * PreAuthPage — Component Tests
 *
 * Uses Vitest + React Testing Library to verify:
 * - Core table rendering
 * - NPHIES eligibility and submission flows
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import PreAuthPage from './PreAuthPage';

// Mock apiClient
vi.mock('../api/apiClient', () => ({
  apiClient: {
    get: vi.fn(),
    post: vi.fn(),
    patch: vi.fn(),
  },
}));

// Mock sonner toast
vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
  },
}));

// Mock FeatureGuard — always show children in tests
vi.mock('@/components/FeatureGuard', () => ({
  FeatureGuard: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

// Mock formatDate
vi.mock('@/lib/utils', () => ({
  formatDate: (d: string) => d?.substring(0, 10) || '',
}));

// Mock lucide-react icons to avoid SVG rendering issues
vi.mock('lucide-react', () => ({
  ShieldCheck: () => <span data-testid="icon-shield" />,
  Upload: () => <span data-testid="icon-upload" />,
  FileCheck: () => <span data-testid="icon-filecheck" />,
  Loader2: () => <span data-testid="icon-loader" />,
  Plus: () => <span data-testid="icon-plus" />,
  Trash2: () => <span data-testid="icon-trash" />,
  X: () => <span data-testid="icon-close" />,
  AlertCircle: () => <span data-testid="icon-alert" />,
  MessageSquareMore: () => <span data-testid="icon-comm" />,
  CheckCircle2: () => <span data-testid="icon-check" />,
  Clock: () => <span data-testid="icon-clock" />,
  FileText: () => <span data-testid="icon-filetext" />,
  Paperclip: () => <span data-testid="icon-paperclip" />,
  RefreshCw: () => <span data-testid="icon-refresh" />,
  Send: () => <span data-testid="icon-send" />,
}));

const { apiClient } = await import('../api/apiClient');
// eslint-disable-next-line @typescript-eslint/no-unused-vars
const { toast } = await import('sonner');

const mockPreAuths = [
  {
    id: 1,
    hospitalId: 1,
    patientId: 10,
    policyId: 5,
    serviceItemId: null,
    authCode: null,
    status: 'PENDING',
    requestedAmount: 500,
    approvedAmount: null,
    expiresAt: null,
    notes: null,
    createdAt: '2026-04-25T10:00:00Z',
    patient: { id: 10, fullName: 'أحمد محمد', mrn: 'MRN-001', insuranceMemberId: 'MEM-123' },
    policy: { id: 5, name: 'Gold Plan', policyNumber: 'POL-001', provider: { id: 1, name: 'بوبا العربية' } },
  },
  {
    id: 2,
    hospitalId: 1,
    patientId: 11,
    policyId: 6,
    serviceItemId: null,
    authCode: 'AUTH-999',
    status: 'APPROVED',
    requestedAmount: 1000,
    approvedAmount: 800,
    expiresAt: '2026-05-25T00:00:00Z',
    notes: null,
    createdAt: '2026-04-20T08:00:00Z',
    patient: { id: 11, fullName: 'فاطمة السعيد', mrn: 'MRN-002', insuranceMemberId: 'MEM-456' },
    policy: { id: 6, name: 'Silver Plan', policyNumber: 'POL-002', provider: { id: 2, name: 'التعاونية' } },
  },
];

describe('PreAuthPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (apiClient.get as ReturnType<typeof vi.fn>).mockResolvedValue({ data: mockPreAuths });
  });

  it('should render the page title', async () => {
    render(<PreAuthPage />);
    expect(screen.getByText(/الموافقات المسبقة/)).toBeDefined();
  });

  it('should load and display pre-authorizations', async () => {
    render(<PreAuthPage />);
    await waitFor(() => {
      expect(screen.getByText('أحمد محمد')).toBeDefined();
      expect(screen.getByText('فاطمة السعيد')).toBeDefined();
    });
  });

  it('shows individual decisions for a partially approved national request', async () => {
    vi.mocked(apiClient.get).mockResolvedValue({ data: [{
      ...mockPreAuths[1],
      nationalLines: [
        { sequence: 1, serviceCode: 'LAB-A', requestedAmount: '800.000', approvedAmount: '800.000' },
        { sequence: 2, serviceCode: 'LAB-B', requestedAmount: '200.000', approvedAmount: '0.000' },
      ],
    }] });
    render(<PreAuthPage />);
    expect(await screen.findByText('موافقة جزئية')).toBeDefined();
    expect(screen.getByText(/LAB-B · 0\.000 \/ 200\.000/)).toBeDefined();
  });

  it('should show PENDING status badge', async () => {
    render(<PreAuthPage />);
    await waitFor(() => {
      expect(screen.getByText('قيد الانتظار')).toBeDefined();
    });
  });

  it('should show APPROVED status badge with auth code', async () => {
    render(<PreAuthPage />);
    await waitFor(() => {
      expect(screen.getByText('موافق عليه')).toBeDefined();
      expect(screen.getByText('AUTH-999')).toBeDefined();
    });
  });

  it('submits a service-specific request with an exact decimal amount', async () => {
    vi.mocked(apiClient.get).mockImplementation(async (url) => {
      if (url === '/insurance/pre-auth/services')
        return { data: [{ id: 25, name: 'أدوية الوصفة', code: 'PHARMACY-DRUGS' }] };
      if (url.startsWith('/patients/search'))
        return { data: [{ id: 10 }] };
      if (url === '/patients/10')
        return { data: { id: 10, fullName: 'Synthetic patient', insurancePolicy: { id: 5 } } };
      if (url === '/insurance/coverage-balance/10')
        return { data: { policyId: 5, cap: '4.000', remainingAmount: '1.334', requiresReconciliation: false } };
      return { data: mockPreAuths };
    });
    vi.mocked(apiClient.post).mockResolvedValue({ data: {} });
    render(<PreAuthPage />);
    fireEvent.click(screen.getByRole('button', { name: /طلب موافقة جديد/ }));
    await screen.findByRole('option', { name: /أدوية الوصفة/ });
    fireEvent.change(screen.getByLabelText('الخدمة المطلوب اعتمادها'), { target: { value: '25' } });
    fireEvent.change(screen.getByPlaceholderText(/MRN-0001/), { target: { value: 'MRN-001' } });
    fireEvent.click(screen.getByRole('button', { name: 'بحث' }));
    await screen.findByText('Synthetic patient');
    expect(await screen.findByText(/1.334/)).toBeInTheDocument();
    fireEvent.change(screen.getByPlaceholderText('مثال: 500'), { target: { value: '2.666' } });
    fireEvent.click(screen.getByRole('button', { name: 'حفظ الطلب' }));
    await waitFor(() => expect(apiClient.post).toHaveBeenCalledWith(
      '/insurance/pre-auth',
      expect.objectContaining({ patientId: 10, policyId: 5, serviceItemId: 25, requestedAmount: '2.666' }),
    ));
  });

  it('requires the decision reason when declining a prescription-linked request', async () => {
    vi.mocked(apiClient.get).mockResolvedValue({ data: [{
      ...mockPreAuths[0],
      isPrescriptionRequest: true,
      prescription: { id: 42, encounterId: 5, status: 'DRAFT', prepaidInvoiceId: null },
    }] });
    vi.mocked(apiClient.patch).mockResolvedValue({ data: {} });
    render(<PreAuthPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'رفض' }));
    const submit = screen.getByRole('button', { name: 'تأكيد الرفض' });
    fireEvent.click(submit);
    expect(apiClient.patch).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('سبب القرار'), {
      target: { value: 'سبب الرفض الموثق' },
    });
    fireEvent.click(submit);
    await waitFor(() => expect(apiClient.patch).toHaveBeenCalledWith(
      '/insurance/pre-auth/1',
      expect.objectContaining({ status: 'REJECTED', decisionReason: 'سبب الرفض الموثق' }),
    ));
  });

  it('should show action buttons only for PENDING pre-auths', async () => {
    render(<PreAuthPage />);
    await waitFor(() => {
      // PENDING row should have action buttons
      const confirmButtons = screen.getAllByText('تأكيد');
      expect(confirmButtons.length).toBe(1);
    });
  });

  it('should render the NPHIES button for PENDING pre-auths', async () => {
    render(<PreAuthPage />);
    await waitFor(() => {
      expect(screen.getByText('نفيس')).toBeDefined();
    });
  });

  it('should open NPHIES modal when clicking the NPHIES button', async () => {
    render(<PreAuthPage />);
    await waitFor(() => screen.getByText('نفيس'));

    fireEvent.click(screen.getByText('نفيس'));

    await waitFor(() => {
      expect(screen.getByText(/إرسال إلى منصة نفيس/)).toBeDefined();
      // Patient and provider names appear in table AND modal
      expect(screen.getAllByText(/أحمد محمد/).length).toBeGreaterThanOrEqual(2);
      expect(screen.getAllByText(/بوبا العربية/).length).toBeGreaterThanOrEqual(2);
    });
  });

  it('should show CPT and ICD-10 input fields in NPHIES modal', async () => {
    render(<PreAuthPage />);
    await waitFor(() => screen.getByText('نفيس'));
    fireEvent.click(screen.getByText('نفيس'));

    await waitFor(() => {
      expect(screen.getByPlaceholderText('رمز CPT')).toBeDefined();
      expect(screen.getByPlaceholderText('رمز ICD-10')).toBeDefined();
    });
  });

  it('should render NPHIES eligibility button in Add modal', async () => {
    render(<PreAuthPage />);
    fireEvent.click(screen.getByText('+ طلب موافقة جديد'));

    await waitFor(() => {
      expect(screen.getByText('أهلية NPHIES')).toBeDefined();
    });
  });

  it('should show add service and add diagnosis buttons in NPHIES modal', async () => {
    render(<PreAuthPage />);
    await waitFor(() => screen.getByText('نفيس'));
    fireEvent.click(screen.getByText('نفيس'));

    await waitFor(() => {
      expect(screen.getByText(/إضافة خدمة/i)).toBeDefined();
      expect(screen.getByText(/إضافة تشخيص/i)).toBeDefined();
    });
  });

  it('opens attachments dialog and uploads a PDF as FormData', async () => {
    vi.mocked(apiClient.get).mockImplementation(async (url) => {
      if (url === '/insurance/pre-auth/1/attachments') {
        return { data: [] };
      }
      return { data: mockPreAuths };
    });
    vi.mocked(apiClient.post).mockResolvedValue({ data: { id: 10 } });

    render(<PreAuthPage />);
    const openButtons = await screen.findAllByRole('button', { name: 'المرفقات' });
    expect(openButtons.length).toBe(2);
    fireEvent.click(openButtons[0]);

    await waitFor(() => {
      expect(apiClient.get).toHaveBeenCalledWith('/insurance/pre-auth/1/attachments');
    });

    const pdfFile = new File(['%PDF-1.4\n'], 'report.pdf', {
      type: 'application/pdf',
    });
    const fileInput = screen.getByLabelText('ملف المرفق');
    fireEvent.change(fileInput, { target: { files: [pdfFile] } });
    fireEvent.click(screen.getByRole('button', { name: 'رفع المرفق' }));

    await waitFor(() => {
      expect(apiClient.post).toHaveBeenCalledWith(
        '/insurance/pre-auth/1/attachments',
        expect.any(FormData),
      );
    });
  });

  it('routes non-prescription PreAuth approvals through governed payer decision endpoint with decisionReason', async () => {
    vi.mocked(apiClient.get).mockResolvedValue({ data: mockPreAuths });
    vi.mocked(apiClient.post).mockClear().mockResolvedValue({ data: { id: 1, status: 'APPROVED' } });
    vi.mocked(apiClient.patch).mockClear();

    render(<PreAuthPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'تأكيد' }));
    fireEvent.change(screen.getByPlaceholderText('مثال: AUTH-987654321'), {
      target: { value: 'AUTH-GOV-01' },
    });
    const confirmBtn = screen.getByRole('button', { name: 'تأكيد الموافقة' });
    fireEvent.click(confirmBtn);
    expect(apiClient.post).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText(/سبب القرار/), {
      target: { value: 'موافقة لجنة التأمين ضمن السقف المتاح' },
    });
    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(apiClient.patch).not.toHaveBeenCalled();
      expect(apiClient.post).toHaveBeenCalledWith(
        '/insurance/payer-portal/pre-auths/1/decision',
        expect.objectContaining({
          requestId: expect.any(String),
          decision: 'APPROVED',
          decisionReason: 'موافقة لجنة التأمين ضمن السقف المتاح',
          authCode: 'AUTH-GOV-01',
        }),
      );
    });
  });

  it('checks national NCHIC eligibility and dispatches a PENDING PreAuth across servers', async () => {
    vi.mocked(apiClient.get).mockResolvedValue({ data: mockPreAuths });
    vi.mocked(apiClient.post)
      .mockClear()
      .mockResolvedValueOnce({
        data: {
          eligible: true,
          payer: { nameAr: 'صندوق التأمين الصحي العام' },
          beneficiary: { beneficiaryName: 'عمر محمد الفيتوري' },
          coverage: {
            annualLimit: '5000.000',
            usedAmount: '100.000',
            reservedAmount: '200.000',
            remainingAmount: '4700.000',
          },
        },
      })
      .mockResolvedValueOnce({
        data: {
          success: true,
          preAuthId: 1,
          caseNumber: 'PA-2026-777',
        },
      });

    render(<PreAuthPage />);

    // Trigger national eligibility check modal
    fireEvent.click(
      await screen.findByRole('button', { name: /فحص الأهلية الوطنية/i }),
    );
    fireEvent.click(screen.getByRole('button', { name: /فحص الأهلية الآن/i }));

    await waitFor(() => {
      expect(apiClient.post).toHaveBeenCalledWith(
        '/rcm/claims/clearinghouse/eligibility',
        expect.objectContaining({
          payerCode: 'LY-PHIF',
          policyNumber: 'PHIF-2026-9001',
          memberNumber: 'MEM-LY-9001',
        }),
      );
    });
    expect(await screen.findByText(/4,700.000|4700.000/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /إلغاء/i }));

    // Trigger PreAuth NCHIC dispatch modal on row 1
    fireEvent.click(screen.getByRole('button', { name: /إرسال لـ NCHIC/i }));
    fireEvent.click(
      screen.getByRole('button', { name: /إرسال وحجز السقف الوطني/i }),
    );

    await waitFor(() => {
      expect(apiClient.post).toHaveBeenCalledWith(
        '/rcm/claims/clearinghouse/pre-auths/1/dispatch',
        expect.objectContaining({
          payerCode: expect.any(String),
          requestId: expect.any(String),
          icd10Code: 'R69',
        }),
      );
    });
  });

  it('supports inline ceiling verification and structured multi-service/diagnosis dispatch inside the upgraded NCHIC modal', async () => {
    vi.mocked(apiClient.get).mockImplementation(async (url) => {
      if (url === '/insurance/pre-auth/1/attachments') {
        return {
          data: [
            {
              id: 77,
              category: 'LAB_RESULT',
              title: 'تقرير مختبر',
              originalFileName: 'cbc.pdf',
              sizeBytes: 20480,
            },
          ],
        };
      }
      return { data: mockPreAuths };
    });
    vi.mocked(apiClient.post)
      .mockClear()
      .mockResolvedValueOnce({
        data: {
          eligible: true,
          payer: { nameAr: 'شركة ليبيا للتأمين' },
          beneficiary: { beneficiaryName: 'أحمد محمد' },
          coverage: {
            annualLimit: '4000.000',
            usedAmount: '200.000',
            reservedAmount: '100.000',
            remainingAmount: '3700.000',
          },
        },
      })
      .mockResolvedValueOnce({
        data: {
          success: true,
          preAuthId: 1,
          caseNumber: 'PA-LY-STRUCT-888',
        },
      });

    render(<PreAuthPage />);
    fireEvent.click(await screen.findByRole('button', { name: /إرسال لـ NCHIC/i }));

    // Existing attachment rendered inside the modal
    expect(await screen.findByText('تقرير مختبر')).toBeInTheDocument();

    // Inline eligibility check inside dispatch modal
    fireEvent.click(
      screen.getByRole('button', { name: /تحقق فوري من سقف المريض الوطني/i }),
    );
    expect(await screen.findByText(/3,700\.000|3700\.000/)).toBeInTheDocument();

    // Update payer quick preset, priority, clinical justification, and add a diagnosis preset
    fireEvent.click(screen.getByRole('button', { name: /ليبيا للتأمين/i }));
    fireEvent.change(screen.getByLabelText(/أولوية المعالجة/i), {
      target: { value: 'stat' },
    });
    fireEvent.click(screen.getByRole('button', { name: /E11\.9/i }));
    fireEvent.change(screen.getByLabelText(/المبرر السريري/i), {
      target: { value: 'متابعة سريرية عاجلة لحالة المريض' },
    });

    // Add second service line
    fireEvent.click(screen.getByRole('button', { name: /إضافة خدمة/i }));
    const codeInputs = screen.getAllByPlaceholderText('رمز الخدمة (CPT)');
    const nameInputs = screen.getAllByPlaceholderText('اسم ووصف الخدمة الطبية');
    const priceInputs = screen.getAllByPlaceholderText('السعر');
    fireEvent.change(codeInputs[1], { target: { value: 'LAB-85025' } });
    fireEvent.change(nameInputs[1], { target: { value: 'تحليل CBC إضافي' } });
    fireEvent.change(priceInputs[1], { target: { value: '0.4167' } });
    fireEvent.change(screen.getAllByPlaceholderText('الكمية')[1], {
      target: { value: '300' },
    });

    fireEvent.click(
      screen.getByRole('button', { name: /إرسال وحجز السقف الوطني/i }),
    );

    await waitFor(() => {
      expect(apiClient.post).toHaveBeenLastCalledWith(
        '/rcm/claims/clearinghouse/pre-auths/1/dispatch',
        expect.objectContaining({
          payerCode: 'LY-LIBYA-INS',
          priority: 'stat',
          icd10Code: 'E11.9',
          clinicalJustification: 'متابعة سريرية عاجلة لحالة المريض',
          services: [
            expect.objectContaining({ unitPrice: '500.0000', quantity: 1 }),
            expect.objectContaining({
              code: 'LAB-85025',
              name: 'تحليل CBC إضافي',
              unitPrice: '0.4167',
              quantity: 300,
            }),
          ],
          diagnoses: [
            expect.objectContaining({ code: 'E11.9', isPrimary: true }),
          ],
        }),
      );
    });
  });
});
