import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { apiClient } from '../../api/apiClient';
import { NursingNotificationCenter } from './NursingNotificationCenter';

vi.mock('../../api/apiClient', () => ({ apiClient: { get: vi.fn() } }));
vi.mock('../../hooks/useNursingWebSocket', () => ({
  useNursingWebSocket: () => ({
    isConnected: true, alerts: [], medicationUpdates: [], vitalsUpdates: [],
  }),
}));

afterEach(cleanup);

const dose = {
  prescriptionItemId: 4, scheduledSlot: '2026-11-30T08:00',
  scheduledTime: '2026-11-30T06:00:00.000Z', drugName: 'دواء تجريبي', dose: '1', route: 'ORAL',
};

it('renders every overdue dose in encounter groups, newest first, and retains alerts without a valid time', async () => {
  vi.mocked(apiClient.get).mockResolvedValue({ data: [
    { encounterId: 3, overdueItems: [dose, { ...dose, scheduledSlot: '2026-11-30T14:00', scheduledTime: '2026-11-30T12:00:00.000Z' }] },
    { encounterId: 6, overdueItems: [
      { ...dose, prescriptionItemId: 9, drugName: 'وقت مفقود', scheduledTime: null },
      { ...dose, prescriptionItemId: 10, drugName: 'وقت غير صالح', scheduledTime: 'invalid' },
    ] },
    { encounterId: 7, overdueItems: [] },
  ] });
  render(<NursingNotificationCenter />);
  fireEvent.click(await screen.findByRole('button', { name: '4' }));
  const titles = screen.getAllByRole('heading', { level: 4 });
  expect(titles.map(title => title.textContent)).toEqual([
    'تأخير دواء: دواء تجريبي', 'تأخير دواء: دواء تجريبي', 'تأخير دواء: وقت مفقود', 'تأخير دواء: وقت غير صالح',
  ]);
  const localTime = new Date('2026-11-30T12:00:00.000Z').toTimeString().slice(0, 5);
  const latest = within(titles[0].parentElement!.parentElement!);
  expect(latest.getByText(localTime)).toBeInTheDocument();
  expect(latest.getByText(/الحالة #3 · 1 ORAL/)).toBeInTheDocument();
  expect(screen.getAllByText('الوقت غير متاح')).toHaveLength(2);
  expect(screen.getAllByText('CRITICAL')).toHaveLength(4);
});

it('opens an empty notification panel when there are no overdue encounters', async () => {
  vi.mocked(apiClient.get).mockResolvedValue({ data: [] });
  render(<NursingNotificationCenter />);
  fireEvent.click(screen.getByRole('button'));
  expect(await screen.findByText('لا توجد إشعارات')).toBeInTheDocument();
});
