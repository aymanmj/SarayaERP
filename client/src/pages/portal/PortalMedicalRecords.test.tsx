import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import PortalMedicalRecords from './PortalMedicalRecords';
import { portalApi } from '../../api/portalApi';
import { usePortalAuthStore } from '../../stores/portalAuthStore';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallback?: string) => fallback || key,
    i18n: { language: 'ar' },
  }),
}));

vi.mock('../../api/portalApi', () => ({
  portalApi: {
    get: vi.fn(),
  },
}));

describe('PortalMedicalRecords dynamic hospital identity & XSS-safe print', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    usePortalAuthStore.setState({
      isAuthenticated: true,
      accessToken: 'portal-token',
      patient: {
        id: 1,
        fullName: 'محمد الطرابلسي',
        mrn: 'MRN-100',
      },
    });
  });

  it('uses hospital displayName from /auth/me, fixes HTML dir, removes hardcoded branding, and escapes XSS in print output', async () => {
    const getMock = portalApi.get as ReturnType<typeof vi.fn>;
    getMock.mockImplementation((url: string) => {
      if (url === '/auth/me') {
        return Promise.resolve({
          data: {
            hospital: {
              id: 7,
              name: 'Tripoli Central Clinic',
              displayNameAr: 'مستشفى طرابلس التخصصي',
            },
          },
        });
      }
      if (url === '/medical/lab-results') {
        return Promise.resolve({
          data: {
            items: [
              {
                id: 55,
                createdAt: '2026-12-01T10:00:00.000Z',
                resultStatus: 'FINAL',
                resultValue: '13.5 <script>alert(1)</script>',
                referenceRange: '12 - 16 g/dL',
                notes: '<b>ملاحظة</b> & فحص',
                test: { name: 'صورة دم <img src=x onerror=alert(2)>' },
              },
            ],
          },
        });
      }
      return Promise.resolve({ data: { items: [] } });
    });

    const writeMock = vi.fn();
    const closeMock = vi.fn();
    const openSpy = vi
      .spyOn(window, 'open')
      .mockReturnValue({
        document: { write: writeMock, close: closeMock },
      } as unknown as Window);

    render(<PortalMedicalRecords />);

    await waitFor(() => {
      expect(getMock).toHaveBeenCalledWith('/auth/me');
    });

    fireEvent.click(screen.getByRole('button', { name: /نتائج التحاليل/ }));

    const downloadBtn = await screen.findByRole('button', {
      name: /تحميل PDF/,
    });
    fireEvent.click(downloadBtn);

    expect(openSpy).toHaveBeenCalledTimes(1);
    expect(writeMock).toHaveBeenCalledTimes(1);
    const writtenHtml = String(writeMock.mock.calls[0][0]);

    expect(writtenHtml).toContain('<html dir="rtl" lang="ar">');
    expect(writtenHtml).not.toContain('dir={isRtl');
    expect(writtenHtml).toContain('مستشفى طرابلس التخصصي');
    expect(writtenHtml).not.toContain('مستشفى السرايا التخصصي');
    expect(writtenHtml).not.toContain('<script>alert(1)</script>');
    expect(writtenHtml).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(writtenHtml).toContain('&lt;img src=x onerror=alert(2)&gt;');
    expect(writtenHtml).toContain('&lt;b&gt;ملاحظة&lt;/b&gt; &amp; فحص');
    expect(closeMock).toHaveBeenCalledTimes(1);

    openSpy.mockRestore();
  });
});
