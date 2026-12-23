import { BadRequestException, NotFoundException } from '@nestjs/common';
import { RadiologyPacsService } from './radiology-pacs.service';
import type { PrismaService } from '../prisma/prisma.service';

describe('RadiologyPacsService health & auto-discover', () => {
  const originalUrl = process.env.RADIOLOGY_ORTHANC_URL;
  const originalUser = process.env.RADIOLOGY_ORTHANC_USERNAME;
  const originalPass = process.env.RADIOLOGY_ORTHANC_PASSWORD;

  afterEach(() => {
    process.env.RADIOLOGY_ORTHANC_URL = originalUrl;
    process.env.RADIOLOGY_ORTHANC_USERNAME = originalUser;
    process.env.RADIOLOGY_ORTHANC_PASSWORD = originalPass;
  });

  it('reports unconfigured health gracefully with station & pending MWL counts', async () => {
    delete process.env.RADIOLOGY_ORTHANC_URL;
    const prismaMock = {
      radiologyStation: { count: jest.fn().mockResolvedValue(2) },
      radiologyOrder: { count: jest.fn().mockResolvedValue(3) },
    };

    const service = new RadiologyPacsService(
      prismaMock as unknown as PrismaService,
    );
    const health = await service.getOrthancHealth(1);
    expect(health.configured).toBe(false);
    expect(health.reachable).toBe(false);
    expect(health.activeStationsCount).toBe(2);
    expect(health.pendingMwlCount).toBe(3);
  });

  it('returns alreadyLinked when study UID exists and enforces IN_PROGRESS + Accession precondition', async () => {
    const prismaMock = {
      radiologyOrder: {
        findFirst: jest
          .fn()
          .mockResolvedValueOnce({
            status: 'COMPLETED',
            dicomAccessionNumber: 'S1-5',
            dicomStudyUid: '1.2.3.4',
          })
          .mockResolvedValueOnce({
            status: 'PENDING',
            dicomAccessionNumber: null,
            dicomStudyUid: null,
          })
          .mockResolvedValueOnce(null),
      },
    };
    const service = new RadiologyPacsService(
      prismaMock as unknown as PrismaService,
    );

    await expect(service.autoDiscoverAndLinkStudy(1, 5, 1)).resolves.toEqual({
      studyInstanceUid: '1.2.3.4',
      alreadyLinked: true,
    });
    await expect(service.autoDiscoverAndLinkStudy(1, 6, 1)).rejects.toThrow(
      BadRequestException,
    );
    await expect(service.autoDiscoverAndLinkStudy(2, 7, 1)).rejects.toThrow(
      NotFoundException,
    );
  });
});
