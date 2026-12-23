import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Job } from 'bullmq';
import { AnalyzerMessageProcessorService } from './analyzer-message-processor.service';

@Processor('hl7-queue')
export class Hl7Consumer extends WorkerHost {
  constructor(private readonly processor: AnalyzerMessageProcessorService) {
    super();
  }

  async process(
    job: Job<{ logId: number; rawMessage: string }>,
  ): Promise<unknown> {
    const protocol = job.name === 'process-astm' ? 'ASTM' : 'HL7';
    return this.processor.processMessageLog(
      job.data.logId,
      job.data.rawMessage,
      protocol,
    );
  }
}
