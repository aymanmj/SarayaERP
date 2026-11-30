import {
  Injectable,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { WaitlistService } from './waitlist.service';

@Injectable()
export class BookingsService {
  constructor(
    private prisma: PrismaService,
    private waitlistService: WaitlistService,
  ) {}

  /**
   * Creates a booking ensuring no overlap with existing confirmed bookings.
   */
  async createBooking(
    hospitalId: number,
    data: {
      resourceId: number;
      encounterId?: number;
      title: string;
      scheduledStart: Date;
      scheduledEnd: Date;
    },
  ) {
    const resource = await this.prisma.resource.findFirst({
      where: { id: data.resourceId, hospitalId },
      select: { id: true },
    });
    if (!resource) {
      throw new NotFoundException(`Resource ${data.resourceId} not found`);
    }

    if (data.encounterId) {
      const encounter = await this.prisma.encounter.findFirst({
        where: { id: data.encounterId, hospitalId },
        select: { id: true },
      });
      if (!encounter) {
        throw new NotFoundException(`Encounter ${data.encounterId} not found`);
      }
    }

    // Conflict Detection Logic
    const overlappingBooking = await this.prisma.resourceBooking.findFirst({
      where: {
        resourceId: data.resourceId,
        resource: { hospitalId },
        status: 'CONFIRMED',
        AND: [
          {
            scheduledStart: { lt: new Date(data.scheduledEnd) },
          },
          {
            scheduledEnd: { gt: new Date(data.scheduledStart) },
          },
        ],
      },
    });

    if (overlappingBooking) {
      throw new ConflictException(
        `Resource ${data.resourceId} is already booked from ${overlappingBooking.scheduledStart.toISOString()} to ${overlappingBooking.scheduledEnd.toISOString()}`,
      );
    }

    const booking = await this.prisma.resourceBooking.create({
      data: {
        ...data,
        status: 'CONFIRMED',
      },
    });

    return booking;
  }

  async getResourceBookings(
    hospitalId: number,
    resourceId: number,
    from: Date,
    to: Date,
  ) {
    const resource = await this.prisma.resource.findFirst({
      where: { id: resourceId, hospitalId },
      select: { id: true },
    });
    if (!resource) {
      throw new NotFoundException(`Resource ${resourceId} not found`);
    }

    return this.prisma.resourceBooking.findMany({
      where: {
        resourceId,
        resource: { hospitalId },
        status: 'CONFIRMED',
        scheduledStart: { gte: from },
        scheduledEnd: { lte: to },
      },
      orderBy: { scheduledStart: 'asc' },
    });
  }

  async cancelBooking(hospitalId: number, bookingId: number) {
    return this.prisma.$transaction(async (tx) => {
      const booking = await tx.resourceBooking.findFirst({
        where: { id: bookingId, resource: { hospitalId } },
        include: { resource: true },
      });
      if (!booking)
        throw new NotFoundException(`Booking ${bookingId} not found`);

      const changed = await tx.resourceBooking.updateMany({
        where: { id: bookingId, resource: { hospitalId }, status: 'CONFIRMED' },
        data: { status: 'CANCELLED' },
      });
      if (changed.count !== 1) {
        throw new ConflictException(
          `Booking ${bookingId} is no longer confirmed`,
        );
      }
      await this.waitlistService.queueFollowUp(tx, hospitalId, booking);
      return tx.resourceBooking.findUniqueOrThrow({ where: { id: bookingId } });
    });
  }
}
