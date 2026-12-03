import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { CDSSService } from './cdss.service';
import { LabResultVerifiedEvent } from '../labs/events/lab-result-verified.event';
import { VitalsRecordedEvent } from '../vitals/events/vitals-recorded.event';
import { CheckLabResultDto, CheckVitalsDto } from './cdss.dto';
import { PrismaService } from '../prisma/prisma.service';

interface PatientProblemAddedPayload {
  hospitalId: number;
  patientId: number;
  icd10Code?: string;
  description?: string;
}

@Injectable()
export class CDSSListener {
  private readonly logger = new Logger(CDSSListener.name);

  constructor(
    private readonly cdssService: CDSSService,
    private readonly prisma: PrismaService,
  ) {}

  private errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }

  @OnEvent('patient.problem_added', { async: true })
  async handlePatientProblemAdded(payload: PatientProblemAddedPayload) {
    this.logger.log(
      `🔔 CDSS triggered for Patient Problem: ${payload.description} (ICD-10: ${payload.icd10Code})`,
    );

    try {
      if (!payload.icd10Code && !payload.description) return;

      // Find any published Clinical Pathway matching the diagnosis
      const matchingPathways = await this.prisma.clinicalPathway.findMany({
        where: {
          hospitalId: payload.hospitalId,
          isActive: true,
          status: 'PUBLISHED',
          targetDiagnosis: {
            contains: payload.icd10Code || payload.description,
            mode: 'insensitive',
          },
        },
        select: { id: true, name: true },
      });

      if (matchingPathways.length > 0) {
        for (const pathway of matchingPathways) {
          // Generate a CDSS Alert suggesting to enroll the patient in the pathway
          await this.prisma.cDSSAlert.create({
            data: {
              hospitalId: payload.hospitalId,
              patientId: payload.patientId,
              alertType: 'PROTOCOL_RECOMMENDATION',
              severity: 'INFO',
              message: `اقتراح مسار رعاية سريرية: ${pathway.name} (بناءً على التشخيص المضاف)`,
              context: {
                pathwayId: pathway.id,
                triggerDescription: payload.description,
              },
            },
          });
          this.logger.log(
            `✅ Pathway Suggestion Generated: ${pathway.name} for patient ${payload.patientId}`,
          );
        }
      }
    } catch (error: unknown) {
      this.logger.error(
        `Error processing problem added event for pathway suggestion: ${this.errorMessage(error)}`,
      );
    }
  }

  @OnEvent('lab.result_verified', { async: true })
  async handleLabResultVerified(payload: LabResultVerifiedEvent) {
    this.logger.log(
      `🔔 CDSS triggered for Lab Result: ${payload.testCode} = ${payload.value}`,
    );

    try {
      const input: CheckLabResultDto & { hospitalId: number } = {
        hospitalId: payload.hospitalId,
        patientId: payload.patientId,
        testCode: payload.testCode,
        value: payload.value,
        unit: payload.unit,
      };

      await this.cdssService.checkLabResultAndAlert(input);

      // ── Auto-eGFR Computation on Creatinine Result ──
      // When a creatinine result is verified, automatically compute eGFR
      // and create a proactive alert if renal function is impaired
      const isCreatinine =
        payload.testCode?.toUpperCase() === 'CREA' ||
        payload.testCode?.toLowerCase().includes('creatinine');

      if (isCreatinine && payload.value > 0) {
        this.logger.log(
          `🧬 Auto-computing eGFR for patient ${payload.patientId} (Creatinine: ${payload.value})`,
        );

        const egfrResult = await this.cdssService.computePatientEGFR(
          payload.hospitalId,
          payload.patientId,
        );

        const egfr = egfrResult?.egfr;
        const ckd = egfrResult?.ckd;
        const creat = egfrResult?.creatinine;

        if (egfrResult.available && egfr && ckd && creat && egfr.value < 60) {
          // Create proactive renal alert
          await this.prisma.cDSSAlert.create({
            data: {
              hospitalId: payload.hospitalId,
              patientId: payload.patientId,
              alertType: 'RENAL_DOSE_ADJUST',
              severity: egfr.value < 30 ? 'CRITICAL' : 'HIGH',
              message: `Auto-eGFR Alert: eGFR = ${egfr.value} mL/min/1.73m² (${ckd.stage}). ${ckd.description}`,
              messageAr: `تنبيه وظائف كلى تلقائي: eGFR = ${egfr.value} (${ckd.stage}). ${ckd.descriptionAr}`,
              context: {
                egfr: egfr.value,
                ckdStage: ckd.stage,
                creatinine: creat.value,
                riskLevel: ckd.riskLevel,
                recommendations: egfrResult.recommendations,
                autoTriggered: true,
              },
            },
          });

          this.logger.warn(
            `⚠️ Renal Alert created: eGFR ${egfr.value} (${ckd.stage}) for patient ${payload.patientId}`,
          );
        }
      }
    } catch (error: unknown) {
      this.logger.error(
        `Error processing lab result event: ${this.errorMessage(error)}`,
      );
    }
  }

  @OnEvent('vitals.recorded', { async: true })
  async handleVitalsRecorded(payload: VitalsRecordedEvent) {
    this.logger.log(
      `🔔 CDSS triggered for Vitals: Patient ${payload.patientId}`,
    );

    try {
      const input: CheckVitalsDto & { hospitalId: number } = {
        hospitalId: payload.hospitalId,
        encounterId: payload.encounterId,
        patientId: payload.patientId,
        ...payload.vitals,
      };

      await this.cdssService.checkVitalsAndAlert(input);
    } catch (error: unknown) {
      this.logger.error(
        `Error processing vitals event: ${this.errorMessage(error)}`,
      );
    }
  }
}
