import type { Response } from 'express';
import { BiometricAttendanceController } from './biometric-attendance.controller';
import type { BiometricAttendanceService } from './biometric-attendance.service';
import type { AdmsRequest } from './adms-device.guard';

function makeMockRes() {
  const res = {
    setHeader: jest.fn(),
    status: jest.fn().mockReturnThis(),
    send: jest.fn().mockReturnThis(),
  };
  return res as unknown as Response & {
    setHeader: jest.Mock;
    status: jest.Mock;
    send: jest.Mock;
  };
}

function makeReq(body: unknown = ''): AdmsRequest {
  return {
    admsDevice: {
      id: 7,
      hospitalId: 1,
      serialNumber: 'ZK-SN-100',
      ipAddress: '192.168.1.90',
      name: 'Main Entrance',
    },
    admsClientIp: '192.168.1.90',
    body,
  } as AdmsRequest;
}

describe('BiometricAttendanceController persistent ADMS stamps & command polling', () => {
  it('returns persisted DB stamps on handshake and saves valid numeric stamps on push', async () => {
    const serviceMock = {
      recordDeviceHeartbeat: jest.fn().mockResolvedValue(undefined),
      getDeviceStamps: jest
        .fn()
        .mockResolvedValue({ attStamp: '12345', opStamp: '678' }),
      saveDeviceStamps: jest.fn().mockResolvedValue(undefined),
      ingestAdmsAttlog: jest.fn().mockResolvedValue({ received: 2 }),
    };

    const controller = new BiometricAttendanceController(
      serviceMock as unknown as BiometricAttendanceService,
    );

    const resHandshake = makeMockRes();
    await controller.admsHandshake(makeReq(), resHandshake);
    expect(serviceMock.getDeviceStamps).toHaveBeenCalledWith(7);
    expect(resHandshake.status).toHaveBeenCalledWith(200);
    const body = String((resHandshake.send.mock.calls[0] as unknown[])[0]);
    expect(body).toContain('Stamp=12345');
    expect(body).toContain('OpStamp=678');

    const resPush = makeMockRes();
    await controller.admsPushData(
      'ATTLOG',
      '12350',
      '680',
      makeReq('101\t2026-12-24 08:00:00\t0\t1'),
      resPush,
    );
    expect(serviceMock.saveDeviceStamps).toHaveBeenCalledWith(
      7,
      '12350',
      '680',
    );
    expect(resPush.send).toHaveBeenCalledWith('OK: 2');
  });

  it('handles /iclock/getrequest and /iclock/devicecmd with heartbeat and OK', async () => {
    const serviceMock = {
      recordDeviceHeartbeat: jest.fn().mockResolvedValue(undefined),
    };
    const controller = new BiometricAttendanceController(
      serviceMock as unknown as BiometricAttendanceService,
    );

    const res1 = makeMockRes();
    await controller.admsGetRequest(makeReq(), res1);
    expect(serviceMock.recordDeviceHeartbeat).toHaveBeenCalledWith(
      7,
      'ZK-SN-100',
      '192.168.1.90',
    );
    expect(res1.status).toHaveBeenCalledWith(200);
    expect(res1.send).toHaveBeenCalledWith('OK');

    const res2 = makeMockRes();
    await controller.admsDeviceCmd(makeReq(), res2);
    expect(serviceMock.recordDeviceHeartbeat).toHaveBeenCalledTimes(2);
    expect(res2.status).toHaveBeenCalledWith(200);
    expect(res2.send).toHaveBeenCalledWith('OK');
  });
});
